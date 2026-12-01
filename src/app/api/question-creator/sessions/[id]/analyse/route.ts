import { createServiceClient } from "@/lib/supabase/service";
import { PUBLIC_SESSION_COLUMNS, type FileFormat } from "@/lib/question-creator/constants";
import { FileRejectedError, dedupeLines, extractFile, verifyFormat, type ExtractedFile } from "@/lib/question-creator/extract";
import { Usage, analyseMaterial } from "@/lib/question-creator/engine";
import { LlmUnavailableError } from "@/lib/question-creator/llm";
import {
  BUCKET, HttpError, assertUuid, handle, json, logGeneration, removeSessionFiles, requireEnabled, requireUser,
} from "@/lib/question-creator/server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const BUDGET_MS = 230_000;

type SourceFile = { name: string; size: number; ext: FileFormat; path?: string };
const publicFile = (f: SourceFile) => ({ name: f.name, size: f.size, ext: f.ext });

/**
 * Reads the uploaded files and builds the session's content representation
 * (summary + per-subtopic notes) with ONE AI call per ≤24k chars of text.
 * The uploaded files are deleted afterwards: everything later works from
 * the notes, so the material is never sent to the AI twice.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const startedAt = Date.now();
    const { id } = await params;
    assertUuid(id);
    const { user, isAdmin } = await requireUser();
    const settings = await requireEnabled(isAdmin);
    const db = createServiceClient();

    // Atomic claim: only one analysis per session, even with double clicks.
    const { data: claimed } = await db.from("qc_sessions").update({ status: "analysing", status_message: null })
      .eq("id", id).eq("user_id", user.id).eq("status", "uploading").select("source_files");
    if (!claimed?.length) throw new HttpError(409, "This upload is already being read, or it has finished.");
    const files = (claimed[0].source_files ?? []) as SourceFile[];

    const usage = new Usage();
    const finish = async (patch: Record<string, unknown>, log: { status: "success" | "failed"; error?: string }) => {
      await db.from("qc_sessions").update(patch).eq("id", id);
      await logGeneration({ sessionId: id, userId: user.id, kind: "analyse", status: log.status, error: log.error, usage, startedAt });
    };
    const reject = async (message: string) => {
      await removeSessionFiles(user.id, id).catch(() => undefined);
      await finish({ status: "unreadable", status_message: message, source_files: files.map(publicFile) }, { status: "failed", error: message });
      throw new HttpError(422, message);
    };

    // 1. Download, verify bytes, extract locally (in upload order).
    const extracted: ExtractedFile[] = [];
    for (const f of files) {
      if (!f.path) return reject("The uploaded files are no longer available. Please upload them again.");
      const { data: blob, error } = await db.storage.from(BUCKET).download(f.path);
      if (error || !blob) return reject(`${f.name} didn't finish uploading. Please try again.`);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      try {
        await verifyFormat(bytes, f.ext, settings.maxFileMb * 1048576);
        extracted.push(await extractFile(f.name, f.ext, bytes));
      } catch (err) {
        if (err instanceof FileRejectedError) return reject(`${f.name}: ${err.message}`);
        throw err;
      }
    }

    const texts = dedupeLines(extracted.map((e) => e.text));
    const text = texts.filter(Boolean).join("\n\n");
    const attachments = extracted.flatMap((e) => e.attachments);
    const notes = extracted.flatMap((e) => e.notes);
    if (text.replace(/\s+/g, "").length < 40 && !attachments.length) {
      return reject("We couldn't find any readable text in these files. Try a clearer photo or a different file.");
    }

    // 2. One analysis pass → notes.
    let analysis;
    try {
      analysis = await analyseMaterial({ text, attachments, deadline: startedAt + BUDGET_MS, usage });
    } catch (err) {
      // AI busy: keep the files so the student can simply retry.
      const message = err instanceof LlmUnavailableError ? err.message : "We couldn't read the material this time. Please try again.";
      await finish({ status: "uploading", status_message: message }, { status: "failed", error: (err as Error).message });
      throw new HttpError(503, message);
    }
    if (!analysis.ok) return reject(`We couldn't use this material: ${analysis.why}`);

    // 3. Save; delete the uploaded files (no longer needed).
    if (analysis.truncated) notes.push("The material was very long, so only the first part was used.");
    await removeSessionFiles(user.id, id).catch(() => undefined);
    const title = (analysis.topic || analysis.subject || files[0]?.name || "Untitled set").slice(0, 120);
    await finish({
      status: "ready",
      status_message: notes.join(" ") || null,
      title,
      subject: analysis.subject,
      class_level: analysis.classLevel && settings.allowedClasses.includes(analysis.classLevel) ? analysis.classLevel : null,
      board: analysis.board,
      topic: analysis.topic,
      summary: analysis.summary,
      subtopics: analysis.subtopics,
      has_diagrams: analysis.hasDiagrams,
      source_files: files.map(publicFile),
      ai_input_tokens: usage.inputTokens,
      ai_output_tokens: usage.outputTokens,
    }, { status: "success" });

    const { data: session } = await db.from("qc_sessions").select(PUBLIC_SESSION_COLUMNS).eq("id", id).single();
    return json({ session });
  });
}
