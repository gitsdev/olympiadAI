// Route helpers for Question Creator. Auth/JSON/error handling are shared
// with the Question Paper Solver; credits go through the existing wallet.

import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { HttpError, assertUuid } from "@/lib/question-paper/server";
import { asJson, callRpc, creditDb, num } from "@/lib/credits/db";
import { scopedUsageKey, type DeductResult } from "@/lib/credits/deduct";
import { CREDIT_UNIT_SIZE, PUBLIC_SESSION_COLUMNS, type QcPublicSettings, type QcSession } from "./constants";
import { FEATURE_KEY, getSettings } from "./settings";
import type { Usage } from "./engine";

export { HttpError, handle, json, requireUser, assertUuid } from "@/lib/question-paper/server";

export const BUCKET = "question-creator";

export async function requireEnabled(isAdmin: boolean): Promise<QcPublicSettings> {
  const settings = await getSettings();
  if (!settings.enabled && !isAdmin) throw new HttpError(503, "Question Creator is switched off right now. Please check back later.");
  return settings;
}

/** Loads a session the caller owns (through RLS, then an explicit owner check). */
export async function getOwnedSession(id: string, userId: string, columns = "*"): Promise<QcSession & Record<string, unknown>> {
  assertUuid(id);
  const supabase = await createClient();
  const { data } = await supabase.from("qc_sessions").select(columns).eq("id", id).eq("user_id", userId).maybeSingle();
  if (!data) throw new HttpError(404, "Question set not found.");
  return data as unknown as QcSession & Record<string, unknown>;
}

export async function getPublicSession(id: string, userId: string): Promise<QcSession> {
  return getOwnedSession(id, userId, PUBLIC_SESSION_COLUMNS);
}

function dayAgo(): string {
  return new Date(Date.now() - 24 * 3600 * 1000).toISOString();
}

/** Generations (analyse counts as the start of a set) in the last 24 h. */
export async function assertDailyQuota(userId: string, isAdmin: boolean, kind: "analyse" | "generate" | "regenerate", limit: number): Promise<void> {
  if (isAdmin) return;
  const { count } = await createServiceClient().from("qc_generation_logs").select("id", { count: "exact", head: true })
    .eq("user_id", userId).eq("kind", kind).gte("created_at", dayAgo());
  if ((count ?? 0) >= limit) {
    const what = kind === "regenerate" ? "regenerate questions" : kind === "analyse" ? "upload study material" : "generate question sets";
    throw new HttpError(429, `You've reached today's limit (${limit}) to ${what}. Please try again tomorrow.`);
  }
}

/**
 * Charges `units` × the feature price atomically (credit_deduct_units,
 * migration 027 → credit_apply). Idempotent on `sessionKey`.
 */
export async function chargeUnits(input: {
  userId: string; units: number; sessionKey: string; referenceId: string; metadata?: Record<string, unknown>;
}): Promise<DeductResult> {
  const raw = asJson<Record<string, unknown>>(await callRpc(creditDb(), "credit_deduct_units", {
    p_user_id: input.userId,
    p_feature_key: FEATURE_KEY,
    p_units: input.units,
    p_idempotency_key: scopedUsageKey(input.userId, FEATURE_KEY, input.sessionKey),
    p_reference_id: input.referenceId,
    p_metadata: input.metadata ?? {},
  }));
  if (raw.ok === true) {
    return { ok: true, status: raw.status as "charged" | "duplicate" | "free", cost: num(raw.cost), balance: num(raw.balance), transactionId: (raw.transaction_id as string | null) ?? null };
  }
  if (raw.error === "INSUFFICIENT_CREDITS") {
    const cost = num(raw.cost), balance = num(raw.balance);
    return { ok: false, error: "INSUFFICIENT_CREDITS", cost, balance, shortfall: Math.max(0, cost - balance) };
  }
  return { ok: false, error: raw.error === "NOT_ELIGIBLE" ? "NOT_ELIGIBLE" : "FEATURE_NOT_FOUND" };
}

export function unitsFor(count: number): number {
  return Math.ceil(count / CREDIT_UNIT_SIZE);
}

export async function logGeneration(row: {
  sessionId: string | null; userId: string; kind: "analyse" | "generate" | "regenerate";
  status: "success" | "partial" | "failed"; error?: string | null; requested?: number; delivered?: number;
  credits?: number; usage?: Usage; startedAt: number;
}): Promise<void> {
  const { error } = await createServiceClient().from("qc_generation_logs").insert({
    session_id: row.sessionId,
    user_id: row.userId,
    kind: row.kind,
    status: row.status,
    error_message: row.error?.slice(0, 500) ?? null,
    requested: row.requested ?? null,
    delivered: row.delivered ?? null,
    credits_charged: row.credits ?? 0,
    providers: row.usage ? [...row.usage.providers] : [],
    input_tokens: row.usage?.inputTokens ?? 0,
    output_tokens: row.usage?.outputTokens ?? 0,
    est_cost_usd: Number((row.usage?.costUsd ?? 0).toFixed(5)),
    duration_ms: Date.now() - row.startedAt,
  });
  if (error) console.error(JSON.stringify({ scope: "qc", event: "log.failed", message: error.message }));
}

/** Adds this call's token usage to the session totals. */
export async function addSessionUsage(sessionId: string, usage: Usage): Promise<void> {
  const db = createServiceClient();
  const { data } = await db.from("qc_sessions").select("ai_input_tokens,ai_output_tokens").eq("id", sessionId).maybeSingle();
  const r = data as { ai_input_tokens?: number; ai_output_tokens?: number } | null;
  await db.from("qc_sessions").update({
    ai_input_tokens: Number(r?.ai_input_tokens ?? 0) + usage.inputTokens,
    ai_output_tokens: Number(r?.ai_output_tokens ?? 0) + usage.outputTokens,
  }).eq("id", sessionId);
}

/** Deletes every stored object under a session's folder. */
export async function removeSessionFiles(userId: string, sessionId: string): Promise<void> {
  const db = createServiceClient();
  const dir = `${userId}/${sessionId}`;
  const { data } = await db.storage.from(BUCKET).list(dir, { limit: 100 });
  const paths = (data ?? []).filter((o) => o.id).map((o) => `${dir}/${o.name}`);
  if (paths.length) await db.storage.from(BUCKET).remove(paths);
}

/** Loads a question the caller owns, and checks its set isn't busy. */
export async function ownedQuestion(id: string, userId: string) {
  assertUuid(id);
  const supabase = await createClient();
  const { data } = await supabase.from("qc_questions").select("*, qc_sessions!inner(status)")
    .eq("id", id).eq("user_id", userId).maybeSingle();
  if (!data) throw new HttpError(404, "Question not found.");
  const row = data as Record<string, unknown> & { qc_sessions: { status: string } };
  if (row.qc_sessions.status === "generating") throw new HttpError(409, "Please wait until the set finishes generating.");
  return row;
}
