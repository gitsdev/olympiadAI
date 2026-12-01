import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { sanitizeFileName } from "@/lib/question-paper/file-check";
import { formatOf } from "@/lib/question-creator/constants";
import {
  BUCKET, HttpError, assertDailyQuota, handle, json, removeSessionFiles, requireEnabled, requireUser,
} from "@/lib/question-creator/server";

export const dynamic = "force-dynamic";

const LIST_COLUMNS = "id,title,subject,class_level,board,topic,total_questions,status,saved,config,created_at,updated_at";

/** My Question Sets. */
export async function GET() {
  return handle(async () => {
    const { user } = await requireUser();
    const supabase = await createClient();
    const { data, error } = await supabase.from("qc_sessions").select(LIST_COLUMNS)
      .eq("user_id", user.id).neq("status", "uploading")
      .order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    return json({ sessions: data ?? [] });
  });
}

const createSchema = z.object({
  files: z.array(z.object({ name: z.string().min(1).max(255), size: z.number().int().positive() })).min(1).max(10),
});

/** Starts a session and returns one signed upload URL per file (private bucket). */
export async function POST(request: Request) {
  return handle(async () => {
    const { user, isAdmin } = await requireUser();
    const settings = await requireEnabled(isAdmin);
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, "Please choose at least one file.");
    const { files } = parsed.data;
    if (files.length > settings.maxFiles) throw new HttpError(400, `You can upload up to ${settings.maxFiles} files at a time.`);
    const maxBytes = settings.maxFileMb * 1048576;
    const meta = files.map((f, i) => {
      const ext = formatOf(f.name);
      if (!ext || !settings.allowedFormats.includes(ext)) {
        throw new HttpError(400, `${sanitizeFileName(f.name)}: this file type isn't supported. Use ${settings.allowedFormats.join(", ").toUpperCase()}.`);
      }
      if (f.size > maxBytes) throw new HttpError(400, `${sanitizeFileName(f.name)} is larger than ${settings.maxFileMb} MB.`);
      return { name: sanitizeFileName(f.name), size: f.size, ext, index: i };
    });
    await assertDailyQuota(user.id, isAdmin, "analyse", settings.dailySetsLimit * 2);

    const db = createServiceClient();
    // Abandoned uploads: remove their files and rows (temporary file cleanup).
    const { data: stale } = await db.from("qc_sessions").select("id").eq("user_id", user.id).eq("status", "uploading");
    for (const s of stale ?? []) {
      await removeSessionFiles(user.id, s.id).catch(() => undefined);
      await db.from("qc_sessions").delete().eq("id", s.id);
    }

    const id = crypto.randomUUID();
    const sourceFiles = meta.map((m) => ({ name: m.name, size: m.size, ext: m.ext, path: `${user.id}/${id}/${m.index}.${m.ext}` }));
    const { error } = await db.from("qc_sessions").insert({ id, user_id: user.id, source_files: sourceFiles, status: "uploading" });
    if (error) throw new Error(error.message);

    const uploads = await Promise.all(sourceFiles.map(async (f) => {
      const { data, error: e } = await db.storage.from(BUCKET).createSignedUploadUrl(f.path, { upsert: true });
      if (e || !data) throw new Error(`upload url: ${e?.message}`);
      return { name: f.name, url: data.signedUrl };
    }));
    return json({ sessionId: id, uploads }, 201);
  });
}
