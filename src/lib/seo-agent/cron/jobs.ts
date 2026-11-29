import "server-only";

// The scheduled jobs (spec §20, §45). Called by the /api/cron/* routes
// (service-role client, triggeredBy CRON) and by the admin "run now"
// buttons (triggeredBy USER). Each job takes a database lock, so two runs
// can't overlap, and logs one summary task; the AI steps it calls log their
// own tasks too.

import type { SupabaseClient } from "@supabase/supabase-js";
import { throwIfDbError } from "../db";
import { errorMessage, seoLog } from "../logger";
import { getSeoSettings } from "../settings-data";
import { zonedDayRange, zonedTimeToUtc, formatZoned } from "../datetime";
import { runPlainTask, type AgentWorkResult } from "../agents/run-task";
import { supabaseTaskStore } from "../agents/task-store";
import {
  analyzeKeywordsCore, generateArticleCore, linkSuggestionsCore, planOpportunityCore, seoCheckCore, type Actor,
} from "../pipeline";
import { buildPublishCheck, ensureCoverImage, loadArticleForPublish, publishArticle } from "../publishing/publisher";
import {
  ANALYSIS_CUTOFF_MS, isRunDay, LINKS_CUTOFF_MS, nextStatusAfterGeneration, pickKeywords, SECOND_ATTEMPT_CUTOFF_MS, SEO_CHECK_CUTOFF_MS, WRITE_CUTOFF_MS,
} from "./rules";
import { chooseOpportunity, createReuseOpportunity, loadOpenOpportunities, loadUnanalysedKeywords } from "./topic-picker";
import { checkTrackedBacklinks } from "../backlinks/service";
import { BudgetExceededError } from "../agents/run-task";
import { autopilotAiSettings, autopilotBudget } from "../autopilot";
import { syncAdminSeoKeywords } from "../keyword-sync";
import type { PublishingMode } from "../constants";

export interface JobResult {
  ok: boolean;
  skipped?: string;
  summary: string;
  details?: Record<string, unknown>;
}

/** Records a run that found nothing to do, so every scheduled run is visible in Agent Tasks. */
async function logQuietRun(db: SupabaseClient, actor: Actor, agentType: string, taskType: string, result: JobResult): Promise<JobResult> {
  return runPlainTask<JobResult>(
    { agentType, taskType, inputSummary: result.skipped, triggeredBy: actor.triggeredBy, createdBy: actor.createdBy },
    { store: supabaseTaskStore(db) },
    async () => ({ result, outputSummary: result.summary }),
  );
}

/** Runs `fn` only if the named lock is free; returns a "skipped" result otherwise. */
async function withLock(db: SupabaseClient, job: string, ttlSeconds: number, fn: () => Promise<JobResult>): Promise<JobResult> {
  const owner = `${job}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  const { data: got, error } = await db.rpc("seo_try_acquire_lock", { p_job: job, p_ttl_seconds: ttlSeconds, p_owner: owner });
  if (error) throw new Error(`Lock error: ${error.message}`);
  if (!got) return { ok: true, skipped: "already-running", summary: `${job} is already running; skipped.` };
  try {
    return await fn();
  } finally {
    await db.rpc("seo_release_lock", { p_job: job, p_owner: owner });
  }
}

/**
 * Cleans up after crashed or timed-out runs, so nothing is left looking
 * "running" forever and claims can be retried.
 */
export async function housekeeping(db: SupabaseClient, now = new Date()): Promise<{ tasks: number; plans: number; articles: number }> {
  const taskCutoff = new Date(now.getTime() - 20 * 60_000).toISOString();
  const claimCutoff = new Date(now.getTime() - 15 * 60_000).toISOString();
  const [tasks, plans, articles] = await Promise.all([
    db.from("seo_agent_tasks").update({ status: "FAILED", completed_at: now.toISOString(), error: "Timed out or crashed: no completion was recorded." })
      .eq("status", "RUNNING").lt("started_at", taskCutoff).select("id"),
    db.from("seo_content_plans").update({ status: "PLANNED" }).eq("status", "GENERATING").lt("updated_at", claimCutoff).select("id"),
    db.from("seo_articles").update({ status: "DRAFT" }).eq("status", "GENERATING").lt("updated_at", claimCutoff).select("id"),
  ]);
  throwIfDbError(tasks.error, "Cleaning stale tasks");
  throwIfDbError(plans.error, "Cleaning stale plans");
  throwIfDbError(articles.error, "Cleaning stale articles");
  const out = { tasks: tasks.data?.length ?? 0, plans: plans.data?.length ?? 0, articles: articles.data?.length ?? 0 };
  if (out.tasks + out.plans + out.articles > 0) seoLog.warn("cron.housekeeping", out);
  return out;
}

// ── Publish due articles ─────────────────────────────────────────────────

export async function publishDueArticles(db: SupabaseClient, actor: Actor, now = new Date()): Promise<JobResult> {
  return withLock(db, "cron:publish-due", 270, async () => {
    const { data, error } = await db.from("seo_articles").select("id, title, scheduled_for")
      .eq("status", "SCHEDULED").lte("scheduled_for", now.toISOString()).order("scheduled_for").limit(10);
    throwIfDbError(error, "Loading due articles");
    const due = (data ?? []) as { id: string; title: string; scheduled_for: string }[];
    if (due.length === 0) {
      return logQuietRun(db, actor, "Scheduler", "publish_due", { ok: true, skipped: "nothing-due", summary: "No scheduled articles were due." });
    }

    return runPlainTask<JobResult>(
      { agentType: "Scheduler", taskType: "publish_due", inputSummary: `${due.length} article(s) due`, triggeredBy: actor.triggeredBy, createdBy: actor.createdBy },
      { store: supabaseTaskStore(db) },
      async () => {
        const results: { id: string; title: string; ok: boolean; url?: string; error?: string }[] = [];
        for (const a of due) {
          // Each publish validates, takes its own lock and logs its own Publisher task.
          const r = await publishArticle(db, a.id, { actorId: actor.createdBy, triggeredBy: actor.triggeredBy });
          results.push(r.ok ? { id: a.id, title: a.title, ok: true, url: r.url } : { id: a.id, title: a.title, ok: false, error: r.error });
        }
        const published = results.filter((r) => r.ok).length;
        const summary = `Published ${published} of ${due.length}` + (published < due.length ? `; ${due.length - published} sent to review` : "");
        return {
          result: { ok: true, summary, details: { results } },
          outputSummary: summary,
        };
      },
    );
  });
}

// ── Daily article ────────────────────────────────────────────────────────

const ACTIVE_PLAN = ["IDEA", "PLANNED"];
const ANALYSIS_BATCH = 10;
const MAX_ANALYSIS_BATCHES = 3;

/**
 * Spec §20, plus the autopilot (migrations 026+): make sure tomorrow (in the
 * configured timezone) has an article. See prepareArticleFor.
 */
export function prepareTomorrowsArticle(db: SupabaseClient, actor: Actor, now = new Date()): Promise<JobResult> {
  return prepareArticleFor(db, actor, 1, now);
}

/**
 * Morning safety net (autopilot only): if today has no article published or
 * scheduled (e.g. last night's run failed its checks), write one now and
 * schedule it for now, so the publishing run right after posts it.
 */
export function catchUpTodaysArticle(db: SupabaseClient, actor: Actor, now = new Date()): Promise<JobResult> {
  return prepareArticleFor(db, actor, 0, now);
}

/**
 * Autopilot on: every day, on the autopilot model, under the daily budget.
 * Syncs keywords from /admin/seo, picks a topic (topic-picker.ts: high
 * priority first, analysing more keywords when needed, reusing clusters
 * when nothing new is left), plans, writes, adds a cover, runs the SEO
 * check and schedules the article to auto-publish if every strict check
 * passes. If the first article fails a check it tries a second topic while
 * there's time. Autopilot off: scheduled runs do nothing; "Run now" works as
 * before, on the main model and the global publishing mode.
 */
async function prepareArticleFor(db: SupabaseClient, actor: Actor, dayOffset: 0 | 1, now: Date): Promise<JobResult> {
  const taskType = dayOffset === 1 ? "prepare_tomorrow" : "catch_up_today";
  return withLock(db, "cron:daily-article", 290, async () => {
    const started = Date.now();
    const elapsed = () => Date.now() - started;
    const baseSettings = await getSeoSettings(db);
    const tz = baseSettings.timezone;
    const autopilot = baseSettings.automationEnabled;
    if (dayOffset === 0 && !autopilot) return { ok: true, skipped: "autopilot-off", summary: "Autopilot is off." };
    if (actor.triggeredBy === "CRON" && !autopilot) {
      return logQuietRun(db, actor, "DailyArticle", taskType,
        { ok: true, skipped: "autopilot-off", summary: "Autopilot is off. Turn it on from the SEO Agent dashboard." });
    }
    // Autopilot AI steps use the autopilot model and are capped by the daily budget.
    const settings = autopilot ? autopilotAiSettings(baseSettings) : baseSettings;
    const mode: PublishingMode = autopilot ? "AUTO_PUBLISH" : settings.publishingMode;
    const aiActor: Actor = autopilot ? { ...actor, budget: autopilotBudget(db, settings, now) } : actor;

    const day = zonedDayRange(now, tz, dayOffset);
    const dayLabel = dayOffset === 1 ? `Tomorrow (${day.date})` : `Today (${day.date})`;
    const { data: plans, error: pErr } = await db.from("seo_content_plans").select("id, status, title")
      .gte("planned_publish_at", day.start.toISOString()).lt("planned_publish_at", day.end.toISOString())
      .not("status", "in", "(ARCHIVED,REJECTED)").order("planned_publish_at");
    throwIfDbError(pErr, "Checking the day's plans");
    const dayPlans = (plans ?? []) as { id: string; status: string; title: string }[];

    const covered = autopilot ? await dayHasArticle(db, day) : await dayHasDraft(db, day, dayPlans);
    if (covered) {
      // The morning check is routine; only log it when it does something.
      if (dayOffset === 0) return { ok: true, skipped: "already-covered", summary: `${dayLabel} already has an article.` };
      return logQuietRun(db, actor, "DailyArticle", taskType, { ok: true, skipped: "already-prepared", summary: `${dayLabel} already has an article.` });
    }

    const steps: string[] = [];
    if (autopilot) {
      try {
        const sync = await syncAdminSeoKeywords(db);
        if (sync.added) steps.push(`Added ${sync.added} keyword(s) from /admin/seo`);
      } catch (err) {
        seoLog.warn("autopilot.keyword_sync_failed", { error: errorMessage(err) });
        steps.push("Keyword sync failed (continuing)");
      }
    }
    const defaultAt = zonedTimeToUtc(day.date, settings.defaultPublishTime, tz);
    // Today's catch-up publishes straight away; tomorrow's goes out at the usual time.
    const publishAt = dayOffset === 0 && defaultAt < now ? now : defaultAt;

    /** Autopilot topic choice (see topic-picker.ts). Returns null when there's nothing at all to write about. */
    const pickOpportunity = async (): Promise<string | null> => {
      let opps = await loadOpenOpportunities(db);
      let unanalysed = await loadUnanalysedKeywords(db);
      for (let batch = 0; ; batch++) {
        const best = pickKeywords(unanalysed, 1)[0]?.priority ?? null;
        const oppId = chooseOpportunity(opps, best);
        if (oppId) return oppId;
        if (!unanalysed.length || batch >= MAX_ANALYSIS_BATCHES || elapsed() > ANALYSIS_CUTOFF_MS) break;
        const picked = pickKeywords(unanalysed, ANALYSIS_BATCH);
        const analysis = await analyzeKeywordsCore(db, settings, picked.map((k) => k.id), aiActor);
        const mix = ["HIGH", "MEDIUM", "LOW"].map((p) => [p, picked.filter((k) => k.priority === p).length] as const).filter(([, n]) => n).map(([p, n]) => `${n} ${p.toLowerCase()}`).join(", ");
        steps.push(`Analysed ${picked.length} keyword(s) (${mix} priority) → ${analysis.clusters.length} cluster(s)`);
        [opps, unanalysed] = await Promise.all([loadOpenOpportunities(db), loadUnanalysedKeywords(db)]);
      }
      // Out of batches or time: take the best open recommendation of any priority…
      const any = chooseOpportunity(opps, null);
      if (any) return any;
      // …or write about an earlier topic again, with a new angle.
      const reuse = await createReuseOpportunity(db, now);
      if (reuse) steps.push(`No new topics left; reusing "${reuse.cluster}" with a new angle`);
      return reuse?.opportunityId ?? null;
    };

    /** Writes, checks and routes one article. */
    const writeAndRoute = async (planId: string) => {
      const { articleId, words } = await generateArticleCore(db, settings, planId, aiActor);
      steps.push(`Wrote ${words} words`);

      // Every post gets at least one picture: a branded cover (no AI cost).
      const written = await loadArticleForPublish(db, articleId);
      if (written) {
        try {
          if ((await ensureCoverImage(db, written)).generated) steps.push("Created cover image");
        } catch (err) {
          seoLog.warn("autopilot.cover_failed", { articleId, error: errorMessage(err) });
          steps.push("Cover image failed; it will be retried at publish time");
        }
      }

      if (elapsed() < SEO_CHECK_CUTOFF_MS) {
        const seo = await seoCheckCore(db, settings, articleId, aiActor);
        steps.push(`SEO ${seo.score}/100${seo.critical.length ? ` (${seo.critical.length} critical)` : ""}`);
      } else steps.push("SEO check skipped (time budget); run it from the editor");
      // Suggestions need a person to accept them, so the autopilot doesn't ask for any;
      // the writer already links to real pages from the plan.
      if (!autopilot) {
        if (elapsed() < LINKS_CUTOFF_MS) {
          const links = await linkSuggestionsCore(db, settings, articleId, aiActor);
          steps.push(`${links.added} link suggestion(s)`);
        } else steps.push("Link suggestions skipped (time budget)");
      }

      // Quality gate + where the draft goes next.
      const full = await loadArticleForPublish(db, articleId);
      const validation = full ? await buildPublishCheck(db, full, mode) : null;
      const next = nextStatusAfterGeneration(mode, validation);
      const { data: planRow } = await db.from("seo_content_plans").select("planned_publish_at").eq("id", planId).maybeSingle();
      const planned = (planRow as { planned_publish_at: string | null } | null)?.planned_publish_at;
      const scheduleAt = planned && Date.parse(planned) >= day.start.getTime() && Date.parse(planned) < day.end.getTime() ? planned : publishAt.toISOString();
      const patch: Record<string, unknown> = { status: next.status };
      if (next.status === "SCHEDULED") Object.assign(patch, { publish_authorization: "AUTO_PUBLISH", scheduled_for: scheduleAt });
      const { error: upErr } = await db.from("seo_articles").update(patch).eq("id", articleId);
      throwIfDbError(upErr, "Updating article status");
      await db.from("seo_content_plans").update({ status: next.status === "SCHEDULED" ? "SCHEDULED" : "REVIEW" }).eq("id", planId);
      steps.push(next.reason);
      return { articleId, status: next.status };
    };

    const run = async (): Promise<AgentWorkResult<JobResult>> => {
      const done = (r: JobResult, entityId?: string): AgentWorkResult<JobResult> => ({ result: r, outputSummary: r.summary, ...(entityId ? { entityId } : {}) });
      let existingPlan = dayPlans.find((p) => ACTIVE_PLAN.includes(p.status))?.id ?? null;
      const attempts = autopilot ? 2 : 1;
      let last: { articleId: string; status: string } | null = null;

      for (let attempt = 1; attempt <= attempts; attempt++) {
        if (attempt > 1) {
          if (elapsed() > SECOND_ATTEMPT_CUTOFF_MS) { steps.push("No time left for a second topic"); break; }
          steps.push("Trying a second topic");
        }
        let planId = existingPlan;
        existingPlan = null;
        if (planId) steps.push(`Used the existing plan for ${day.date}`);
        else if (autopilot) {
          const oppId = await pickOpportunity();
          if (!oppId) {
            const msg = steps.concat("Nothing to write about: there are no keywords or clusters. Add keywords on /admin/seo or in the SEO Agent.").join("; ");
            return done({ ok: true, skipped: "no-keywords", summary: msg });
          }
          if (elapsed() > WRITE_CUTOFF_MS) { steps.push("Out of time before writing; the next run will continue"); break; }
          planId = (await planOpportunityCore(db, settings, oppId, aiActor, { publishAt })).planId;
          steps.push(`Planned for ${formatZoned(publishAt, tz)}`);
        } else {
          if (settings.contentPlanningFrequency === "OFF") {
            return done({ ok: true, skipped: "planning-off", summary: `Nothing planned for ${day.date} and automatic planning is off.` });
          }
          let oppId = await oldestOpenOpportunity(db);
          if (!oppId) {
            const picked = pickKeywords(await loadUnanalysedKeywords(db), ANALYSIS_BATCH);
            if (picked.length === 0) {
              return done({ ok: true, skipped: "no-keywords", summary: "Nothing to write about: every keyword has been analysed and there are no open new-article recommendations. Add keywords to keep the daily article going." });
            }
            const analysis = await analyzeKeywordsCore(db, settings, picked.map((k) => k.id), aiActor);
            steps.push(`Analysed ${picked.length} keyword(s) → ${analysis.clusters.length} cluster(s)`);
            oppId = await oldestOpenOpportunity(db);
            if (!oppId) return done({ ok: true, skipped: "no-opportunity", summary: steps.concat("No new-article opportunity").join("; ") });
          }
          planId = (await planOpportunityCore(db, settings, oppId, aiActor, { publishAt })).planId;
          steps.push(`Planned for ${formatZoned(publishAt, tz)}`);
        }

        last = await writeAndRoute(planId);
        if (last.status !== "REVIEW_REQUIRED") break;
      }

      const summary = steps.join("; ");
      seoLog.info("cron.daily_article", { ...last, autopilot, dayOffset, elapsedMs: elapsed() });
      return done({ ok: true, summary, details: last ?? undefined }, last?.articleId);
    };

    const label = autopilot ? `Autopilot (${settings.aiModel}, budget $${settings.automationDailyBudgetUsd.toFixed(2)}/day)` : "Manual run";
    return runPlainTask<JobResult>(
      { agentType: "DailyArticle", taskType, inputSummary: `${label}: article for ${day.date} (${tz})`, triggeredBy: actor.triggeredBy, createdBy: actor.createdBy },
      { store: supabaseTaskStore(db) },
      async () => {
        try {
          return await run();
        } catch (err) {
          // A budget stop is expected behaviour, not a crash: record it with the steps done so far.
          if (!(err instanceof BudgetExceededError)) throw err;
          const summary = steps.concat(`Stopped: ${err.message}`).join("; ");
          return { result: { ok: true, skipped: "budget", summary }, outputSummary: summary, failed: err.message };
        }
      },
    );
  });
}

/** Autopilot: the day is covered once an article is scheduled or published for it (a failed draft doesn't count). */
async function dayHasArticle(db: SupabaseClient, day: { start: Date; end: Date }): Promise<boolean> {
  const s = day.start.toISOString();
  const e = day.end.toISOString();
  const [scheduled, published, posts] = await Promise.all([
    db.from("seo_articles").select("id").in("status", ["SCHEDULED", "PUBLISHED"]).gte("scheduled_for", s).lt("scheduled_for", e).limit(1),
    db.from("seo_articles").select("id").eq("status", "PUBLISHED").gte("published_at", s).lt("published_at", e).limit(1),
    // A post written by hand in /admin/blog counts too.
    db.from("blog_posts").select("id").eq("status", "published").gte("published_at", s).lt("published_at", e).limit(1),
  ]);
  throwIfDbError(scheduled.error, "Checking scheduled articles");
  throwIfDbError(published.error, "Checking published articles");
  throwIfDbError(posts.error, "Checking blog posts");
  return Boolean(scheduled.data?.length || published.data?.length || posts.data?.length);
}

/** Manual runs: any article dated that day, or a plan that's past the IDEA/PLANNED stage. */
async function dayHasDraft(db: SupabaseClient, day: { start: Date; end: Date }, plans: { status: string }[]): Promise<boolean> {
  const { data, error } = await db.from("seo_articles").select("id")
    .gte("scheduled_for", day.start.toISOString()).lt("scheduled_for", day.end.toISOString()).not("status", "in", "(ARCHIVED,REJECTED)").limit(1);
  throwIfDbError(error, "Checking the day's articles");
  return Boolean(data?.length) || plans.some((p) => !ACTIVE_PLAN.includes(p.status));
}

// ── Backlink checks (spec §29) ───────────────────────────────────────────

/** Rechecks tracked backlinks on the configured run day (default weekly, Mondays). */
export async function checkBacklinksJob(db: SupabaseClient, actor: Actor, now = new Date()): Promise<JobResult> {
  return withLock(db, "cron:backlinks", 290, async () => {
    const settings = await getSeoSettings(db);
    if (actor.triggeredBy === "CRON" && !isRunDay(settings.backlinkCheckFrequency, now, settings.timezone)) {
      return { ok: true, skipped: "not-a-run-day", summary: `Backlink checks run ${settings.backlinkCheckFrequency.toLowerCase()}; not today.` };
    }
    const r = await checkTrackedBacklinks(db, actor);
    return { ok: true, summary: `Checked ${r.checked} backlink(s): ${r.active} active, ${r.lost} lost, ${r.errors} unreachable.`, details: r };
  });
}

async function oldestOpenOpportunity(db: SupabaseClient): Promise<string | null> {
  const { data, error } = await db.from("seo_content_opportunities").select("id")
    .eq("status", "OPEN").eq("type", "NEW_ARTICLE").in("cannibalization_risk", ["NONE", "LOW"])
    .order("created_at").limit(1).maybeSingle();
  throwIfDbError(error, "Loading opportunities");
  return (data as { id: string } | null)?.id ?? null;
}

/** Runs a job with housekeeping first; never throws (cron failures must not block the next run). */
export async function runCronJob(db: SupabaseClient, name: string, job: () => Promise<JobResult>): Promise<JobResult> {
  try {
    await housekeeping(db);
  } catch (err) {
    seoLog.error("cron.housekeeping_failed", { job: name, error: errorMessage(err) });
  }
  try {
    const r = await job();
    seoLog.info("cron.done", { job: name, ...r });
    return r;
  } catch (err) {
    seoLog.error("cron.failed", { job: name, error: errorMessage(err) });
    return { ok: false, summary: `${name} failed: ${errorMessage(err)}` };
  }
}
