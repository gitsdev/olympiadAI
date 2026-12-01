// Provider chain for Question Creator. Same approach as
// src/lib/questions/generate.ts (free-tier Gemini/Groq first, per-call
// timeouts, cooldowns on overloaded providers), plus:
//  - multimodal input (images, scanned PDFs) for Gemini and Claude;
//  - JSON mode instead of a fixed schema, so one chain serves every
//    question type (the reply is validated server-side in validate.ts);
//  - token usage + estimated cost per call, for the admin dashboard.
// Claude Haiku is the paid last resort, used only if every free provider fails.

import "server-only";
import { GoogleGenAI } from "@google/genai";
import Groq from "groq-sdk";
import Anthropic from "@anthropic-ai/sdk";
import { MODEL_PRICING } from "@/lib/admin/question-paper-stats";
import { parseJson } from "./validate";

export interface Attachment { mime: string; data: Uint8Array }

export interface LlmRequest {
  system: string;
  text: string;
  files?: Attachment[];
  maxOutputTokens: number;
  /** Absolute ms epoch; calls aren't started without MIN_CALL_MS left. */
  deadline: number;
  /** Rotates the healthy provider list so parallel batches spread across quotas. */
  offset?: number;
  /** Accept the parsed reply, or return false to try the next provider. */
  accept?: (data: unknown) => boolean;
}

export interface LlmResult {
  data: unknown;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export class LlmUnavailableError extends Error {
  constructor(readonly attempts: string[]) {
    super("Our AI is very busy right now. Please try again in a minute.");
    this.name = "LlmUnavailableError";
  }
}

const CALL_TIMEOUT_MS = 60_000;
const MIN_CALL_MS = 8_000;
const HAIKU = process.env.QC_FALLBACK_MODEL || "claude-haiku-5-5";

interface Provider {
  id: string;
  vision: boolean;
  available: () => boolean;
  call: (req: LlmRequest, timeoutMs: number) => Promise<{ text: string; inTok: number; outTok: number }>;
}

let genai: GoogleGenAI | null = null;
function gemini(model: string): Provider {
  return {
    id: `gemini:${model}`,
    vision: true,
    available: () => Boolean(process.env.GEMINI_API_KEY),
    async call(req, timeoutMs) {
      genai ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const parts: Array<Record<string, unknown>> = [{ text: req.text }];
      for (const f of req.files ?? []) parts.push({ inlineData: { mimeType: f.mime, data: Buffer.from(f.data).toString("base64") } });
      const res = await genai.models.generateContent({
        model,
        contents: [{ role: "user", parts }],
        config: {
          systemInstruction: req.system,
          responseMimeType: "application/json",
          maxOutputTokens: req.maxOutputTokens,
          temperature: 0.4,
          abortSignal: AbortSignal.timeout(timeoutMs),
        },
      });
      const u = res.usageMetadata;
      return {
        text: res.text ?? "",
        inTok: u?.promptTokenCount ?? 0,
        outTok: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
      };
    },
  };
}

function groq(model: string): Provider {
  return {
    id: `groq:${model}`,
    vision: false,
    available: () => Boolean(process.env.GROQ_API_KEY),
    async call(req, timeoutMs) {
      const client = new Groq({ apiKey: process.env.GROQ_API_KEY, maxRetries: 0, timeout: timeoutMs });
      const res = await client.chat.completions.create({
        model,
        max_completion_tokens: req.maxOutputTokens,
        temperature: 0.4,
        ...(model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" as const } : {}),
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.text }],
      });
      return {
        text: res.choices[0]?.message?.content ?? "",
        inTok: res.usage?.prompt_tokens ?? 0,
        outTok: res.usage?.completion_tokens ?? 0,
      };
    },
  };
}

let anthropic: Anthropic | null = null;
function claude(model: string): Provider {
  return {
    id: `anthropic:${model}`,
    vision: true,
    available: () => Boolean(process.env.ANTHROPIC_API_KEY),
    async call(req, timeoutMs) {
      anthropic ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 });
      const content: Anthropic.ContentBlockParam[] = [];
      for (const f of req.files ?? []) {
        const data = Buffer.from(f.data).toString("base64");
        if (f.mime === "application/pdf") {
          content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data } });
        } else {
          content.push({ type: "image", source: { type: "base64", media_type: f.mime as "image/png" | "image/jpeg" | "image/webp", data } });
        }
      }
      content.push({ type: "text", text: `${req.text}\n\nReply with the JSON only.` });
      const res = await anthropic.messages.create(
        { model, max_tokens: req.maxOutputTokens, system: req.system, messages: [{ role: "user", content }] },
        { timeout: timeoutMs },
      );
      const text = res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("");
      return { text, inTok: res.usage.input_tokens, outTok: res.usage.output_tokens };
    },
  };
}

// Order = preference (cheapest first; Gemini/Groq free tiers cost nothing).
const PROVIDERS: Provider[] = [
  gemini("gemini-3.5-flash-lite"),
  groq("openai/gpt-oss-120b"),
  groq("openai/gpt-oss-20b"),
  gemini("gemini-3.5-flash"),
  claude(HAIKU),
];

const cooldownUntil = new Map<string, number>();

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number })?.status;
}

function order(needVision: boolean, offset: number): Provider[] {
  const now = Date.now();
  const usable = PROVIDERS.filter((p) => p.available() && (!needVision || p.vision));
  // The paid fallback always stays last, whatever the rotation.
  const free = usable.filter((p) => !p.id.startsWith("anthropic:"));
  const paid = usable.filter((p) => p.id.startsWith("anthropic:"));
  const healthy = free.filter((p) => (cooldownUntil.get(p.id) ?? 0) <= now);
  const cooling = free.filter((p) => (cooldownUntil.get(p.id) ?? 0) > now);
  const k = healthy.length ? offset % healthy.length : 0;
  return [...healthy.slice(k), ...healthy.slice(0, k), ...cooling, ...paid];
}

export function estimateCostUsd(provider: string, inTok: number, outTok: number): number {
  const model = provider.split(":")[1] ?? "";
  const p = MODEL_PRICING[model];
  return p ? (inTok * p.input + outTok * p.output) / 1_000_000 : 0;
}

/** One JSON call, walking the provider chain until a reply parses and is accepted. */
export async function callJson(req: LlmRequest): Promise<LlmResult> {
  const needVision = Boolean(req.files?.length);
  const attempts: string[] = [];
  for (const p of order(needVision, req.offset ?? 0)) {
    const remaining = req.deadline - Date.now();
    if (remaining < MIN_CALL_MS) break;
    try {
      const r = await p.call(req, Math.min(CALL_TIMEOUT_MS, remaining));
      const data = parseJson(r.text);
      if (data !== null && (!req.accept || req.accept(data))) {
        cooldownUntil.delete(p.id);
        return { data, provider: p.id, inputTokens: r.inTok, outputTokens: r.outTok, costUsd: estimateCostUsd(p.id, r.inTok, r.outTok) };
      }
      attempts.push(`${p.id}:unusable`);
    } catch (err) {
      const status = statusOf(err);
      if (status === undefined || status === 408 || status === 429 || status >= 500) {
        cooldownUntil.set(p.id, Date.now() + (status === 429 ? 60_000 : 30_000));
      }
      attempts.push(`${p.id}:${status ?? "timeout"}`);
      console.warn(JSON.stringify({ scope: "qc.llm", provider: p.id, status: status ?? "timeout",
        message: (err as Error)?.message?.slice(0, 160) }));
    }
  }
  throw new LlmUnavailableError(attempts);
}
