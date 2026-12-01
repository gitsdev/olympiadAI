import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { BOARDS, PUBLIC_QUESTION_COLUMNS, PUBLIC_SESSION_COLUMNS } from "@/lib/question-creator/constants";
import {
  HttpError, getOwnedSession, getPublicSession, handle, json, removeSessionFiles, requireUser,
} from "@/lib/question-creator/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const { user } = await requireUser();
    const session = await getPublicSession(id, user.id);
    const supabase = await createClient();
    const { data: questions } = await supabase.from("qc_questions").select(PUBLIC_QUESTION_COLUMNS)
      .eq("session_id", id).eq("user_id", user.id).order("question_number");
    return json({ session, questions: questions ?? [] });
  });
}

const patchSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  subject: z.string().trim().min(1).max(60).nullable().optional(),
  classLevel: z.number().int().min(1).max(10).nullable().optional(),
  board: z.enum(BOARDS).nullable().optional(),
  topic: z.string().trim().min(1).max(120).nullable().optional(),
  saved: z.boolean().optional(),
});

export async function PATCH(request: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const { user } = await requireUser();
    const session = await getOwnedSession(id, user.id, "id,status");
    if (session.status === "generating" || session.status === "analysing") throw new HttpError(409, "Please wait until the current step finishes.");
    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, "Please check the details and try again.");
    const p = parsed.data;
    const patch: Record<string, unknown> = {};
    if (p.title !== undefined) patch.title = p.title;
    if (p.subject !== undefined) patch.subject = p.subject;
    if (p.classLevel !== undefined) patch.class_level = p.classLevel;
    if (p.board !== undefined) patch.board = p.board;
    if (p.topic !== undefined) patch.topic = p.topic;
    if (p.saved !== undefined) patch.saved = p.saved;
    const db = createServiceClient();
    const { data, error } = await db.from("qc_sessions").update(patch).eq("id", id).eq("user_id", user.id).select(PUBLIC_SESSION_COLUMNS).single();
    if (error) throw new Error(error.message);
    return json({ session: data });
  });
}

export async function DELETE(_request: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const { user } = await requireUser();
    const session = await getOwnedSession(id, user.id, "id,status");
    if (session.status === "generating" || session.status === "analysing") throw new HttpError(409, "Please wait until the current step finishes.");
    await removeSessionFiles(user.id, id).catch(() => undefined);
    const { error } = await createServiceClient().from("qc_sessions").delete().eq("id", id).eq("user_id", user.id);
    if (error) throw new Error(error.message);
    return json({ ok: true });
  });
}
