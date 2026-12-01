"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin/auth";
import { logAdminAction } from "@/lib/admin/audit";
import { createServiceClient } from "@/lib/supabase/service";
import { FILE_FORMATS, QUESTION_TYPES } from "@/lib/question-creator/constants";
import { clearSettingsCache } from "@/lib/question-creator/settings";

const schema = z.object({
  enabled: z.boolean(),
  min_questions: z.number().int().min(1).max(100),
  max_questions: z.number().int().min(1).max(100),
  max_file_mb: z.number().int().min(1).max(15),
  max_files: z.number().int().min(1).max(10),
  allowed_formats: z.array(z.enum(FILE_FORMATS)).min(1),
  allowed_classes: z.array(z.number().int().min(1).max(10)).min(1),
  allowed_types: z.array(z.enum(QUESTION_TYPES)).min(1),
  daily_sets_limit: z.number().int().min(1).max(200),
  daily_regen_limit: z.number().int().min(0).max(500),
}).refine((v) => v.min_questions <= v.max_questions, { message: "Minimum questions must not exceed the maximum." });

export type QcSettingsInput = z.infer<typeof schema>;

export async function saveQuestionCreatorSettings(input: QcSettingsInput): Promise<{ error: string | null }> {
  const admin = await requireAdmin();
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid settings." };
  const { error } = await createServiceClient().from("qc_settings")
    .update({ ...parsed.data, updated_by: admin.id }).eq("id", 1);
  if (error) return { error: error.message };
  clearSettingsCache();
  await logAdminAction(admin.id, "question_creator_settings_updated", "qc_settings", null, parsed.data);
  revalidatePath("/admin/question-creator");
  return { error: null };
}
