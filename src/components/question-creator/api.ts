"use client";

import { ApiError, uploadWithProgress } from "@/components/question-paper/api";
import type { GenerationConfig, QcBoard, QcPublicSettings, QcQuestion, QcSession } from "@/lib/question-creator/constants";

export { ApiError, uploadWithProgress };

/** Error carrying the server's JSON body (e.g. INSUFFICIENT_CREDITS details). */
export class QcApiError extends ApiError {
  constructor(message: string, status: number, readonly body: Record<string, unknown>) {
    super(message, status);
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  } catch {
    throw new QcApiError("You seem to be offline. Check your connection and try again.", 0, {});
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new QcApiError(typeof body.error === "string" ? body.error : "Something went wrong. Please try again.", res.status, body);
  return body as T;
}

export type SessionListItem = Pick<QcSession,
  "id" | "title" | "subject" | "class_level" | "board" | "topic" | "total_questions" | "status" | "saved" | "config" | "created_at">;

const post = (body?: unknown): RequestInit => ({ method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

export const qcApi = {
  settings: () => call<{ settings: QcPublicSettings; isAdmin: boolean }>("/api/question-creator/settings"),
  list: () => call<{ sessions: SessionListItem[] }>("/api/question-creator/sessions"),
  create: (files: { name: string; size: number }[]) =>
    call<{ sessionId: string; uploads: { name: string; url: string }[] }>("/api/question-creator/sessions", post({ files })),
  analyse: (id: string) => call<{ session: QcSession }>(`/api/question-creator/sessions/${id}/analyse`, post()),
  get: (id: string) => call<{ session: QcSession; questions: QcQuestion[] }>(`/api/question-creator/sessions/${id}`),
  update: (id: string, patch: { title?: string; subject?: string | null; classLevel?: number | null; board?: QcBoard | null; topic?: string | null; saved?: boolean }) =>
    call<{ session: QcSession }>(`/api/question-creator/sessions/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  remove: (id: string) => call<{ ok: true }>(`/api/question-creator/sessions/${id}`, { method: "DELETE" }),
  generate: (id: string, body: GenerationConfig & { requestId: string; subject?: string | null; classLevel?: number | null; board?: QcBoard | null; topic?: string | null }) =>
    call<{ session: QcSession; questions: QcQuestion[]; complete: boolean; charged: boolean }>(`/api/question-creator/sessions/${id}/generate`, post(body)),
  clone: (id: string) => call<{ sessionId: string }>(`/api/question-creator/sessions/${id}/clone`, post()),
  updateQuestion: (id: string, patch: Pick<QcQuestion, "question_text" | "options" | "correct_answer" | "explanation" | "marks">) =>
    call<{ question: QcQuestion }>(`/api/question-creator/questions/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteQuestion: (id: string) => call<{ ok: true }>(`/api/question-creator/questions/${id}`, { method: "DELETE" }),
  regenerateQuestion: (id: string) => call<{ question: QcQuestion }>(`/api/question-creator/questions/${id}/regenerate`, post()),
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
