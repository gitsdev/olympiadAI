import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import {
  DEFAULT_SETTINGS, FILE_FORMATS, QUESTION_TYPES, type FileFormat, type QcPublicSettings, type QuestionType,
} from "./constants";

export const FEATURE_KEY = "question_creator" as const;

let cache: { at: number; value: QcPublicSettings } | null = null;
const TTL_MS = 15_000;

/** Admin-configured settings + current credit price. Falls back to defaults if migration 027 isn't applied. */
export async function getSettings(fresh = false): Promise<QcPublicSettings> {
  if (!fresh && cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const db = createServiceClient();
  const [{ data: s, error }, { data: price }] = await Promise.all([
    db.from("qc_settings").select("*").eq("id", 1).maybeSingle(),
    db.from("feature_credit_costs").select("credit_cost,is_enabled").eq("feature_key", FEATURE_KEY).maybeSingle(),
  ]);
  if (error) console.error(JSON.stringify({ scope: "qc", event: "settings.read_failed", message: error.message }));
  const row = (s ?? {}) as Record<string, unknown>;
  const p = price as { credit_cost?: number | null; is_enabled?: boolean } | null;
  const value: QcPublicSettings = {
    enabled: typeof row.enabled === "boolean" ? row.enabled : DEFAULT_SETTINGS.enabled,
    minQuestions: Number(row.min_questions ?? DEFAULT_SETTINGS.minQuestions),
    maxQuestions: Number(row.max_questions ?? DEFAULT_SETTINGS.maxQuestions),
    maxFileMb: Number(row.max_file_mb ?? DEFAULT_SETTINGS.maxFileMb),
    maxFiles: Number(row.max_files ?? DEFAULT_SETTINGS.maxFiles),
    allowedFormats: ((row.allowed_formats as string[] | undefined) ?? DEFAULT_SETTINGS.allowedFormats)
      .filter((f): f is FileFormat => (FILE_FORMATS as readonly string[]).includes(f)),
    allowedClasses: ((row.allowed_classes as number[] | undefined) ?? DEFAULT_SETTINGS.allowedClasses).map(Number),
    allowedTypes: ((row.allowed_types as string[] | undefined) ?? DEFAULT_SETTINGS.allowedTypes)
      .filter((t): t is QuestionType => (QUESTION_TYPES as readonly string[]).includes(t)),
    dailySetsLimit: Number(row.daily_sets_limit ?? DEFAULT_SETTINGS.dailySetsLimit),
    dailyRegenLimit: Number(row.daily_regen_limit ?? DEFAULT_SETTINGS.dailyRegenLimit),
    creditsPerUnit: p?.is_enabled && p.credit_cost ? Number(p.credit_cost) : null,
  };
  cache = { at: Date.now(), value };
  return value;
}

export function clearSettingsCache() {
  cache = null;
}
