import { createServiceClient } from "@/lib/supabase/service";
import { HttpError, getOwnedSession, handle, json, requireEnabled, requireUser } from "@/lib/question-creator/server";

export const dynamic = "force-dynamic";

/**
 * "Generate another set": a new session built from the SAME stored notes.
 * No re-upload and no re-analysis, so it costs no AI tokens until the
 * student generates.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    const { user, isAdmin } = await requireUser();
    await requireEnabled(isAdmin);
    const src = await getOwnedSession(id, user.id,
      "title,subject,class_level,board,topic,summary,subtopics,has_diagrams,source_files,config,status");
    const subtopics = src.subtopics as unknown[];
    if (!Array.isArray(subtopics) || !subtopics.length) throw new HttpError(409, "This set's study material is no longer available.");
    const variant = Number((src.config as { variant?: number })?.variant ?? 1) + 1;
    const newId = crypto.randomUUID();
    const { error } = await createServiceClient().from("qc_sessions").insert({
      id: newId,
      user_id: user.id,
      title: `${String(src.title).replace(/ \(set \d+\)$/, "")} (set ${variant})`.slice(0, 120),
      subject: src.subject, class_level: src.class_level, board: src.board, topic: src.topic,
      summary: src.summary, subtopics: src.subtopics, has_diagrams: src.has_diagrams,
      source_files: src.source_files,
      config: { ...(src.config as object), variant },
      status: "ready",
    });
    if (error) throw new Error(error.message);
    return json({ sessionId: newId }, 201);
  });
}
