import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/service";
import { DIFFICULTIES, PUBLIC_QUESTION_COLUMNS, type QuestionType } from "@/lib/question-creator/constants";
import { validateEdit } from "@/lib/question-creator/validate";
import { HttpError, handle, json, ownedQuestion, requireUser } from "@/lib/question-creator/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  question_text: z.string().max(4000),
  options: z.unknown(),
  correct_answer: z.unknown(),
  explanation: z.string().max(4000).nullable(),
  marks: z.number().int().nullable(),
  difficulty: z.enum(DIFFICULTIES).optional(),
});

export async function PATCH(request: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const { user } = await requireUser();
    const q = await ownedQuestion(id, user.id);
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, "Please check the question and try again.");
    const v = validateEdit(q.question_type as QuestionType, parsed.data as Parameters<typeof validateEdit>[1]);
    if (!v.ok) throw new HttpError(400, v.error);
    const { data, error } = await createServiceClient().from("qc_questions")
      .update({ ...v.value, ...(parsed.data.difficulty ? { difficulty: parsed.data.difficulty } : {}) })
      .eq("id", id).eq("user_id", user.id).select(PUBLIC_QUESTION_COLUMNS).single();
    if (error) throw new Error(error.message);
    return json({ question: data });
  });
}

export async function DELETE(_request: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const { user } = await requireUser();
    const q = await ownedQuestion(id, user.id);
    const db = createServiceClient();
    const { error } = await db.from("qc_questions").delete().eq("id", id).eq("user_id", user.id);
    if (error) throw new Error(error.message);
    // Renumber the rest so numbers stay 1..n.
    const { data: rest } = await db.from("qc_questions").select("id,question_number")
      .eq("session_id", q.session_id as string).order("question_number");
    await Promise.all((rest ?? []).map((r, i) => r.question_number === i + 1 ? null
      : db.from("qc_questions").update({ question_number: i + 1 }).eq("id", r.id)));
    await db.from("qc_sessions").update({ total_questions: rest?.length ?? 0 }).eq("id", q.session_id as string);
    return json({ ok: true });
  });
}
