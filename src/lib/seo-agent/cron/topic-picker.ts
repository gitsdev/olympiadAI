// How the autopilot chooses what to write, so there's an article every day:
//   1. an open new-article recommendation, highest keyword priority first,
//      unless unanalysed keywords of a higher priority are waiting;
//   2. otherwise analyse the next batch of keywords (HIGH → MEDIUM → LOW);
//   3. when nothing new is left, reuse a cluster (keywords already used are
//      fine) with a new angle, least recently written first.
// The rules are pure and unit-tested; the queries are below them.

import type { SupabaseClient } from "@supabase/supabase-js";
import { throwIfDbError } from "../db";

export type KeywordPriority = "HIGH" | "MEDIUM" | "LOW";
const RANK: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
export const priorityRank = (p: string | null | undefined) => RANK[p ?? "MEDIUM"] ?? 1;

/** Overlap levels the autopilot accepts. The publisher's duplicate-text check still blocks real duplicates. */
export const AUTOPILOT_RISKS = ["NONE", "LOW", "MEDIUM"] as const;

export interface OpportunityCandidate {
  id: string;
  priority: string;
  risk: string;
  createdAt: string;
}

/**
 * The best open recommendation, or null when there's none, or when a
 * higher-priority keyword hasn't been analysed yet (analyse that first).
 */
export function chooseOpportunity(opps: OpportunityCandidate[], bestUnanalysed: string | null): string | null {
  const riskRank = (r: string) => (AUTOPILOT_RISKS as readonly string[]).indexOf(r);
  const eligible = opps
    .filter((o) => riskRank(o.risk) >= 0)
    // Priority first; within a priority, less overlap first; then oldest.
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || riskRank(a.risk) - riskRank(b.risk) || a.createdAt.localeCompare(b.createdAt));
  const best = eligible[0];
  if (!best) return null;
  if (bestUnanalysed && priorityRank(bestUnanalysed) < priorityRank(best.priority)) return null;
  return best.id;
}

export interface ReuseCandidate {
  id: string;
  name: string;
  priority: string;
  /** Most recent content plan for the cluster, if any. */
  lastPlannedAt: string | null;
}

/** Clusters written about this recently go to the back of the queue. */
export const REUSE_COOLDOWN_DAYS = 14;

/** Cluster to reuse: not used in the last 14 days first, then priority, then least recently written. */
export function chooseReuseCluster(clusters: ReuseCandidate[], now = new Date()): ReuseCandidate | null {
  const cutoff = now.getTime() - REUSE_COOLDOWN_DAYS * 86_400_000;
  const recent = (c: ReuseCandidate) => (c.lastPlannedAt && Date.parse(c.lastPlannedAt) > cutoff ? 1 : 0);
  return [...clusters].sort((a, b) =>
    recent(a) - recent(b)
    || priorityRank(a.priority) - priorityRank(b.priority)
    || (a.lastPlannedAt ?? "").localeCompare(b.lastPlannedAt ?? ""),
  )[0] ?? null;
}

/** The brief for a reused topic: a genuinely new angle, never a rewrite of what's there. */
export function reuseReason(clusterName: string, existingTitles: string[], questions: string[]): string {
  const titles = [...new Set(existingTitles.map((t) => t.trim()).filter(Boolean))].slice(0, 12);
  const qs = questions.filter(Boolean).slice(0, 8);
  return [
    `Autopilot reuse: write a NEW article for "${clusterName}" with a different angle from what OlympiadIQ already has.`,
    titles.length ? `Existing articles on this topic (do not repeat their titles, structure or main points): ${titles.map((t) => `"${t}"`).join("; ")}.` : "",
    qs.length ? `Good fresh angles are questions people search for, e.g.: ${qs.join("; ")}.` : "Pick a specific sub-topic, class level, study plan or common-mistakes angle.",
    "The title must be clearly different from the existing ones.",
  ].filter(Boolean).join(" ");
}

// ── Queries ──────────────────────────────────────────────────────────────

type MemberRow = { role: string; seo_keywords: { priority: string } | null };

/** Highest priority among a cluster's keywords. */
function clusterPriority(members: MemberRow[]): KeywordPriority {
  const best = members.map((m) => m.seo_keywords?.priority).filter(Boolean).sort((a, b) => priorityRank(a) - priorityRank(b))[0];
  return (best as KeywordPriority) ?? "MEDIUM";
}

export async function loadOpenOpportunities(db: SupabaseClient): Promise<OpportunityCandidate[]> {
  const { data, error } = await db.from("seo_content_opportunities")
    .select("id, created_at, cannibalization_risk, seo_keyword_clusters(status, seo_keyword_cluster_members(role, seo_keywords(priority)))")
    .eq("status", "OPEN").eq("type", "NEW_ARTICLE").in("cannibalization_risk", [...AUTOPILOT_RISKS])
    .order("created_at").limit(100);
  throwIfDbError(error, "Loading recommendations");
  type Row = { id: string; created_at: string; cannibalization_risk: string; seo_keyword_clusters: { status: string; seo_keyword_cluster_members: MemberRow[] } | null };
  return ((data ?? []) as unknown as Row[])
    .filter((r) => r.seo_keyword_clusters?.status !== "ARCHIVED")
    .map((r) => ({ id: r.id, createdAt: r.created_at, risk: r.cannibalization_risk, priority: clusterPriority(r.seo_keyword_clusters?.seo_keyword_cluster_members ?? []) }));
}

export interface UnanalysedKeyword { id: string; priority: string; created_at: string }

export async function loadUnanalysedKeywords(db: SupabaseClient): Promise<UnanalysedKeyword[]> {
  const { data, error } = await db.from("seo_keywords_overview").select("id, priority, created_at")
    .eq("status", "ACTIVE").eq("is_clustered", false).limit(500);
  throwIfDbError(error, "Loading keywords");
  return (data ?? []) as UnanalysedKeyword[];
}

/** Picks a cluster to write about again and opens a new-article recommendation for it. Returns its id, or null if there are no clusters. */
export async function createReuseOpportunity(db: SupabaseClient, now = new Date()): Promise<{ opportunityId: string; cluster: string } | null> {
  const { data, error } = await db.from("seo_keyword_clusters")
    .select("id, name, question_keywords, seo_keyword_cluster_members(role, seo_keywords(priority)), seo_content_plans(title, created_at), seo_content_opportunities(related_blog_post_ids)")
    .eq("status", "ACTIVE").limit(300);
  throwIfDbError(error, "Loading clusters");
  type Row = {
    id: string; name: string; question_keywords: string[];
    seo_keyword_cluster_members: MemberRow[];
    seo_content_plans: { title: string; created_at: string }[];
    seo_content_opportunities: { related_blog_post_ids: string[] }[];
  };
  const rows = (data ?? []) as unknown as Row[];
  const pick = chooseReuseCluster(rows.map((r) => ({
    id: r.id, name: r.name, priority: clusterPriority(r.seo_keyword_cluster_members),
    lastPlannedAt: r.seo_content_plans.map((p) => p.created_at).sort().at(-1) ?? null,
  })), now);
  if (!pick) return null;

  const row = rows.find((r) => r.id === pick.id)!;
  const postIds = [...new Set(row.seo_content_opportunities.flatMap((o) => o.related_blog_post_ids ?? []))];
  let postTitles: string[] = [];
  if (postIds.length) {
    const { data: posts, error: pErr } = await db.from("blog_posts").select("title").in("id", postIds.slice(0, 20));
    throwIfDbError(pErr, "Loading related posts");
    postTitles = ((posts ?? []) as { title: string }[]).map((p) => p.title);
  }
  const { data: ins, error: insErr } = await db.from("seo_content_opportunities").insert({
    cluster_id: row.id,
    type: "NEW_ARTICLE",
    title: null,
    reason: reuseReason(row.name, [...row.seo_content_plans.map((p) => p.title), ...postTitles], row.question_keywords ?? []),
    related_blog_post_ids: postIds,
    cannibalization_risk: postIds.length || row.seo_content_plans.length ? "MEDIUM" : "LOW",
    source: "KEYWORD_ANALYSIS",
    status: "OPEN",
  }).select("id").single();
  throwIfDbError(insErr, "Creating reuse recommendation");
  return { opportunityId: (ins as { id: string }).id, cluster: row.name };
}
