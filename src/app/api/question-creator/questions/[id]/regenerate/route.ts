import { createServiceClient } from "@/lib/supabase/service";
import { PUBLIC_QUESTION_COLUMNS, type QcDifficulty, type QcSubtopic, type QuestionType } from "@/lib/question-creator/constants";
import { Usage, regenerateOne } from "@/lib/question-creator/engine";
import { LlmUnavailableError } from "@/lib/question-creator/llm";
import { contextLine } from "@/lib/question-creator/prompts";
import {
  HttpError, addSessionUsage, assertDailyQuota, handle, json, logGeneration, ownedQuestion, requireEnabled, requireUser,
} from "@/lib/question-creator/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Replaces one question with a new one of the same type, difficulty and
 * subtopic. Sends only that subtopic's notes (a few hundred tokens). Free,
 * but limited per day in the admin settings.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const startedAt = Date.now();
    const { id } = await params;
    const { user, isAdmin } = await requireUser();
    const settings = await requireEnabled(isAdmin);
    if (!isAdmin && settings.dailyRegenLimit === 0) throw new HttpError(403, "Regenerating questions is switched off.");
    await assertDailyQuota(user.id, isAdmin, "regenerate", settings.dailyRegenLimit);
    const q = await ownedQuestion(id, user.id);
    const sessionId = q.session_id as string;

    const db = createServiceClient();
    const [{ data: s }, { data: others }] = await Promise.all([
      db.from("qc_sessions").select("subject,class_level,board,topic,subtopics,has_diagrams,config").eq("id", sessionId).single(),
      db.from("qc_questions").select("question_text").eq("session_id", sessionId).eq("topic", q.topic as string ?? "").limit(12),
    ]);
    const session = s as { subject: string | null; class_level: number | null; board: string | null; topic: string | null;
      subtopics: QcSubtopic[]; has_diagrams: boolean; config: { includeExplanations?: boolean } };

    const usage = new Usage();
    let next = null;
    try {
      next = await regenerateOne({
        context: contextLine(session),
        subtopics: session.subtopics,
        hasDiagrams: session.has_diagrams,
        type: q.question_type as QuestionType,
        difficulty: q.difficulty as QcDifficulty,
        topic: q.topic as string | null,
        includeExplanations: session.config?.includeExplanations !== false,
        avoid: [q.question_text as string, ...(others ?? []).map((o) => o.question_text as string)],
        deadline: startedAt + 90_000,
        usage,
      });
    } catch (err) {
      await logGeneration({ sessionId, userId: user.id, kind: "regenerate", status: "failed", error: (err as Error).message, requested: 1, delivered: 0, usage, startedAt });
      throw new HttpError(503, err instanceof LlmUnavailableError ? err.message : "We couldn't create a new question. Please try again.");
    }
    await addSessionUsage(sessionId, usage);
    if (!next) {
      await logGeneration({ sessionId, userId: user.id, kind: "regenerate", status: "failed", error: "no valid question", requested: 1, delivered: 0, usage, startedAt });
      throw new HttpError(503, "We couldn't create a different question of this type. Please try again.");
    }
    const { data, error } = await db.from("qc_questions").update({
      question_text: next.question_text, options: next.options, correct_answer: next.correct_answer,
      explanation: next.explanation, topic: next.topic,
      marks: q.marks === null ? null : next.marks,
    }).eq("id", id).eq("user_id", user.id).select(PUBLIC_QUESTION_COLUMNS).single();
    if (error) throw new Error(error.message);
    await logGeneration({ sessionId, userId: user.id, kind: "regenerate", status: "success", requested: 1, delivered: 1, usage, startedAt });
    return json({ question: data });
  });
}
