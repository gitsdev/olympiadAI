import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/service";
import { deductErrorResponse } from "@/lib/credits/deduct";
import { refundFailedStart } from "@/lib/credits/feature";
import {
  BOARDS, PUBLIC_QUESTION_COLUMNS, PUBLIC_SESSION_COLUMNS, QUESTION_TYPES, totalOf,
  type QcSubtopic, type SessionStatus,
} from "@/lib/question-creator/constants";
import { Usage, generateSet } from "@/lib/question-creator/engine";
import { contextLine } from "@/lib/question-creator/prompts";
import {
  HttpError, addSessionUsage, assertDailyQuota, assertUuid, chargeUnits, handle, json, logGeneration,
  requireEnabled, requireUser, unitsFor,
} from "@/lib/question-creator/server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
/** Generation deadline, well under maxDuration so the refund always runs. */
const BUDGET_MS = 200_000;
const GENERATABLE: SessionStatus[] = ["ready", "generated", "partial", "failed"];

const count = z.number().int().min(0).max(100);
const schema = z.object({
  requestId: z.string().uuid(),
  counts: z.object({ easy: count, medium: count, hard: count }),
  types: z.union([z.literal("auto"), z.array(z.enum(QUESTION_TYPES)).min(1)]),
  includeAnswers: z.boolean(),
  includeExplanations: z.boolean(),
  includeMarks: z.boolean(),
  // Optional corrections from the confirmation screen.
  subject: z.string().trim().min(1).max(60).nullish(),
  classLevel: z.number().int().min(1).max(10).nullish(),
  board: z.enum(BOARDS).nullish(),
  topic: z.string().trim().min(1).max(120).nullish(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const startedAt = Date.now();
    const { id } = await params;
    assertUuid(id);
    const { user, isAdmin } = await requireUser();
    const settings = await requireEnabled(isAdmin);
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, "Please check your settings and try again.");
    const cfg = parsed.data;

    const total = totalOf(cfg.counts);
    if (total < settings.minQuestions || total > settings.maxQuestions) {
      throw new HttpError(400, `Choose between ${settings.minQuestions} and ${settings.maxQuestions} questions.`);
    }
    if (cfg.types !== "auto" && cfg.types.some((t) => !settings.allowedTypes.includes(t))) {
      throw new HttpError(400, "One of the selected question types isn't available.");
    }
    if (cfg.classLevel && !settings.allowedClasses.includes(cfg.classLevel)) {
      throw new HttpError(400, "That class isn't available for Question Creator.");
    }
    await assertDailyQuota(user.id, isAdmin, "generate", settings.dailySetsLimit);

    const db = createServiceClient();
    const { data: before } = await db.from("qc_sessions").select("status,updated_at,user_id").eq("id", id).maybeSingle();
    if (!before || before.user_id !== user.id) throw new HttpError(404, "Question set not found.");
    // A "generating" row older than the function limit is a crashed run — allow a retry.
    const stale = before.status === "generating" && Date.now() - new Date(before.updated_at).getTime() > 6 * 60_000;
    const prevStatus: SessionStatus = stale ? "failed" : (before.status as SessionStatus);
    if (!GENERATABLE.includes(prevStatus)) {
      throw new HttpError(409, before.status === "generating" ? "Your questions are already being created." : "This material isn't ready yet.");
    }

    // Atomic lock (prevents duplicate generations from repeated clicks).
    const meta: Record<string, unknown> = {};
    if (cfg.subject) meta.subject = cfg.subject;
    if (cfg.classLevel) meta.class_level = cfg.classLevel;
    if (cfg.board) meta.board = cfg.board;
    if (cfg.topic) meta.topic = cfg.topic;
    const { data: locked } = await db.from("qc_sessions")
      .update({ ...meta, status: "generating", status_message: null })
      .eq("id", id).eq("status", before.status).eq("updated_at", before.updated_at)
      .select("subject,class_level,board,topic,subtopics,has_diagrams,config");
    if (!locked?.length) throw new HttpError(409, "Your questions are already being created.");
    const session = locked[0] as {
      subject: string | null; class_level: number | null; board: string | null; topic: string | null;
      subtopics: QcSubtopic[]; has_diagrams: boolean; config: { variant?: number };
    };
    const unlock = (patch: Record<string, unknown>) => db.from("qc_sessions").update(patch).eq("id", id);

    // Credits: one atomic charge for ceil(total/10) units. Admins are exempt.
    let charged: { transactionId: string; cost: number } | null = null;
    if (!isAdmin) {
      let charge;
      try {
        charge = await chargeUnits({
          userId: user.id, units: unitsFor(total), sessionKey: `qc-${id}-${cfg.requestId}`, referenceId: id,
          metadata: { questions: total },
        });
      } catch (err) {
        await unlock({ status: prevStatus });
        throw err;
      }
      if (!charge.ok) {
        await unlock({ status: prevStatus });
        const { status, body } = deductErrorResponse(charge);
        return json(body, status);
      }
      if (charge.status !== "free" && charge.transactionId) charged = { transactionId: charge.transactionId, cost: charge.cost };
    }

    const usage = new Usage();
    const config = {
      counts: cfg.counts, types: cfg.types, includeAnswers: cfg.includeAnswers,
      includeExplanations: cfg.includeExplanations, includeMarks: cfg.includeMarks, variant: session.config?.variant,
    };
    let result: Awaited<ReturnType<typeof generateSet>> = { questions: [], skipped: [] };
    let error: string | null = null;
    try {
      result = await generateSet({
        context: contextLine(session),
        subtopics: session.subtopics,
        hasDiagrams: session.has_diagrams,
        counts: cfg.counts,
        types: cfg.types,
        allowedTypes: settings.allowedTypes,
        includeExplanations: cfg.includeExplanations,
        variant: session.config?.variant,
        deadline: startedAt + BUDGET_MS,
        usage,
      });
    } catch (err) {
      error = (err as Error).message;
    }
    const delivered = result.questions.length;
    const complete = delivered === total;

    // Anything short of the full set is refunded (never charge for an incomplete result).
    let refunded = false;
    if (charged && !complete) {
      const r = await refundFailedStart({ userId: user.id, transactionId: charged.transactionId, reason: `question creator delivered ${delivered}/${total}` }).catch(() => null);
      refunded = Boolean(r?.ok);
    }

    if (delivered > 0) {
      await db.from("qc_questions").delete().eq("session_id", id);
      const { error: insErr } = await db.from("qc_questions").insert(result.questions.map((q, i) => ({
        session_id: id, user_id: user.id, question_number: i + 1,
        question_type: q.question_type, difficulty: q.difficulty, topic: q.topic,
        question_text: q.question_text, options: q.options, correct_answer: q.correct_answer,
        explanation: q.explanation, marks: cfg.includeMarks ? q.marks : null,
      })));
      if (insErr) {
        error = insErr.message;
        if (charged && complete) await refundFailedStart({ userId: user.id, transactionId: charged.transactionId, reason: "question creator save failed" }).catch(() => null);
      }
    }

    const ok = delivered > 0 && !error;
    const skippedNote = result.skipped.length ? ` Note: ${result.skipped[0]}` : "";
    const message = !ok
      ? `We couldn't create questions this time${error && /types suit/.test(error) ? `: ${error}` : ". Please try again in a minute"}.${charged ? " Your credits were returned." : ""}`
      : complete
        ? (skippedNote.trim() || null)
        : `Only ${delivered} of ${total} questions could be created from this material.${charged && refunded ? " You were not charged for this set." : ""}${skippedNote}`;

    await unlock({
      status: ok ? (complete ? "generated" : "partial") : (prevStatus === "generated" || prevStatus === "partial" ? prevStatus : "failed"),
      status_message: message,
      ...(ok ? { total_questions: delivered, config } : {}),
    });
    await addSessionUsage(id, usage);
    await logGeneration({
      sessionId: id, userId: user.id, kind: "generate", status: ok ? (complete ? "success" : "partial") : "failed",
      error, requested: total, delivered, credits: charged && complete && !error ? charged.cost : 0, usage, startedAt,
    });

    if (!ok) throw new HttpError(503, message!);
    const [{ data: s }, { data: questions }] = await Promise.all([
      db.from("qc_sessions").select(PUBLIC_SESSION_COLUMNS).eq("id", id).single(),
      db.from("qc_questions").select(PUBLIC_QUESTION_COLUMNS).eq("session_id", id).order("question_number"),
    ]);
    return json({ session: s, questions: questions ?? [], complete, charged: Boolean(charged && complete) });
  });
}
