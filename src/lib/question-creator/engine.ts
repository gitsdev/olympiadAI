// The AI steps, as functions with no database access (routes persist the
// results). Usage is accumulated so every call is logged and costed.

import "server-only";
import { BOARDS, type QcBoard, type QcDifficulty, type QcSubtopic, type QuestionType } from "./constants";
import { callJson, type Attachment } from "./llm";
import { ANALYSE_SYSTEM, GENERATE_SYSTEM, analyseUser, generateUser } from "./prompts";
import { itemsOf, questionKey, validateItem, type ValidQuestion } from "./validate";

export class Usage {
  inputTokens = 0;
  outputTokens = 0;
  costUsd = 0;
  providers = new Set<string>();
  add(r: { provider: string; inputTokens: number; outputTokens: number; costUsd: number }) {
    this.inputTokens += r.inputTokens;
    this.outputTokens += r.outputTokens;
    this.costUsd += r.costUsd;
    this.providers.add(r.provider);
  }
}

/* ── Analysis ──────────────────────────────────────────────────────── */
/** Characters of extracted text per analysis call (~6k tokens). */
export const ANALYSE_CHUNK_CHARS = 24_000;
/** Chunks analysed at most — bounds the cost of very large uploads. */
export const MAX_ANALYSE_CHUNKS = 3;

export interface Analysis {
  ok: boolean;
  why?: string;
  subject: string | null;
  classLevel: number | null;
  board: QcBoard | null;
  topic: string | null;
  summary: string;
  hasDiagrams: boolean;
  subtopics: QcSubtopic[];
  truncated: boolean;
}

function s(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function parseAnalysis(d: unknown): Omit<Analysis, "truncated"> | null {
  if (!d || typeof d !== "object") return null;
  const r = d as Record<string, unknown>;
  if (r.ok === false) {
    return { ok: false, why: s(r.why, 200) || "The material could not be read.", subject: null, classLevel: null, board: null, topic: null, summary: "", hasDiagrams: false, subtopics: [] };
  }
  const st = Array.isArray(r.st) ? r.st : [];
  const subtopics = st
    .map((x) => ({ name: s((x as Record<string, unknown>)?.n, 80), notes: s((x as Record<string, unknown>)?.k, 1600) }))
    .filter((x) => x.name && x.notes.length >= 20)
    .slice(0, 10);
  if (!subtopics.length) return null;
  const cls = Number(r.cls);
  const board = s(r.board, 10);
  return {
    ok: true,
    subject: s(r.subj, 60) || null,
    classLevel: Number.isInteger(cls) && cls >= 1 && cls <= 10 ? cls : null,
    board: (BOARDS as readonly string[]).includes(board) ? (board as QcBoard) : null,
    topic: s(r.topic, 120) || null,
    summary: s(r.sum, 600),
    hasDiagrams: r.diag === true,
    subtopics,
  };
}

/**
 * Splits text into chunks on paragraph boundaries, keeping at most
 * MAX_ANALYSE_CHUNKS (the rest is reported as truncated).
 */
export function chunkText(text: string, size = ANALYSE_CHUNK_CHARS, max = MAX_ANALYSE_CHUNKS): { chunks: string[]; truncated: boolean } {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest && chunks.length < max) {
    if (rest.length <= size) { chunks.push(rest); rest = ""; break; }
    let cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.6) cut = size;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return { chunks, truncated: rest.length > 0 };
}

/** Merges per-chunk analyses: metadata from the first readable part, subtopics merged by name. */
export function mergeAnalyses(parts: Omit<Analysis, "truncated">[]): Omit<Analysis, "truncated"> {
  const good = parts.filter((p) => p.ok);
  if (!good.length) return parts[0];
  const byName = new Map<string, QcSubtopic>();
  for (const p of good) {
    for (const st of p.subtopics) {
      const key = st.name.toLowerCase();
      const prev = byName.get(key);
      if (prev) prev.notes = `${prev.notes} ${st.notes}`.slice(0, 2000);
      else byName.set(key, { ...st });
    }
  }
  const first = good[0];
  return {
    ...first,
    hasDiagrams: good.some((p) => p.hasDiagrams),
    summary: first.summary,
    subtopics: [...byName.values()].slice(0, 10),
  };
}

export async function analyseMaterial(input: {
  text: string;
  attachments: Attachment[];
  deadline: number;
  usage: Usage;
}): Promise<Analysis> {
  const { chunks, truncated } = chunkText(input.text);
  // Attachments (images, scanned pages) go with the first call only.
  const calls = chunks.length ? chunks : [""];
  const results = await Promise.all(calls.map(async (chunk, i) => {
    const r = await callJson({
      system: ANALYSE_SYSTEM,
      text: analyseUser(chunk, calls.length > 1 ? { i: i + 1, n: calls.length } : undefined),
      files: i === 0 ? input.attachments : undefined,
      maxOutputTokens: 3000,
      deadline: input.deadline,
      offset: i,
      accept: (d) => parseAnalysis(d) !== null,
    });
    input.usage.add(r);
    return parseAnalysis(r.data)!;
  }));
  return { ...mergeAnalyses(results), truncated };
}

/* ── Generation ────────────────────────────────────────────────────── */
export const BATCH_SIZE = 10;
const MAX_ROUNDS = 4;

export interface GenerateInput {
  context: string;
  subtopics: QcSubtopic[];
  hasDiagrams: boolean;
  counts: Record<QcDifficulty, number>;
  types: QuestionType[] | "auto";
  allowedTypes: QuestionType[];
  includeExplanations: boolean;
  /** Question texts that must not be repeated (e.g. the rest of the set). */
  avoid?: string[];
  variant?: number;
  deadline: number;
  usage: Usage;
}

export interface GenerateOutput {
  questions: ValidQuestion[];
  skipped: string[];
}

function notesFor(subtopics: QcSubtopic[], idx: number[]): string {
  return idx.map((i) => `[${i}] ${subtopics[i].name}: ${subtopics[i].notes}`).join("\n");
}

/** Which subtopics a batch sees: all when few, else a round-robin share (fewer input tokens). */
export function subtopicShare(total: number, batch: number, batches: number): number[] {
  const all = Array.from({ length: total }, (_, i) => i);
  if (total <= 2 || batches <= 1) return all;
  const groups = Math.min(batches, total);
  return all.filter((i) => i % groups === batch % groups);
}

function maxTokensFor(n: number, explain: boolean): number {
  return Math.min(8192, 500 + n * (explain ? 260 : 180));
}

export async function generateSet(input: GenerateInput): Promise<GenerateOutput> {
  const allowed = input.types === "auto" ? input.allowedTypes : input.types.filter((t) => input.allowedTypes.includes(t));
  const usable = allowed.filter((t) => t !== "diagram" || input.hasDiagrams);
  if (!usable.length) throw new Error("None of the selected question types suit this material.");
  const names = input.subtopics.map((s) => s.name);
  const byDiff: Record<QcDifficulty, ValidQuestion[]> = { easy: [], medium: [], hard: [] };
  const seen = new Set((input.avoid ?? []).map(questionKey));
  const skipped = new Set<string>();

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const jobs: { d: QcDifficulty; n: number }[] = [];
    for (const d of ["easy", "medium", "hard"] as const) {
      for (let left = input.counts[d] - byDiff[d].length; left > 0; left -= BATCH_SIZE) jobs.push({ d, n: Math.min(BATCH_SIZE, left) });
    }
    if (!jobs.length || input.deadline - Date.now() < 10_000) break;
    const avoid = round === 0
      ? (input.avoid ?? []).slice(-15)
      : [...(input.avoid ?? []), ...Object.values(byDiff).flat().map((q) => q.question_text)].slice(-20);

    const results = await Promise.all(jobs.map(async (job, i) => {
      const share = subtopicShare(names.length, i, jobs.length);
      try {
        const r = await callJson({
          system: GENERATE_SYSTEM,
          text: generateUser({
            context: input.context, difficulty: job.d, n: job.n,
            types: input.types === "auto" ? "auto" : usable, allowed: usable,
            explain: input.includeExplanations, notes: notesFor(input.subtopics, share),
            avoid: avoid.map((q) => q.slice(0, 70)), variant: input.variant,
          }),
          maxOutputTokens: maxTokensFor(job.n, input.includeExplanations),
          deadline: input.deadline,
          offset: i + round,
          accept: (d) => itemsOf(d).length > 0,
        });
        input.usage.add(r);
        const skip = (r.data as { skip?: unknown })?.skip;
        if (typeof skip === "string" && skip.trim()) skipped.add(skip.trim().slice(0, 200));
        return { job, items: itemsOf(r.data) };
      } catch {
        return { job, items: [] as unknown[] };
      }
    }));

    for (const { job, items } of results) {
      for (const item of items) {
        if (byDiff[job.d].length >= input.counts[job.d]) break;
        const q = validateItem(item, {
          difficulty: job.d, allowedTypes: usable, subtopics: names,
          hasDiagrams: input.hasDiagrams, includeExplanations: input.includeExplanations,
        });
        if (!q) continue;
        const key = questionKey(q.question_text);
        if (seen.has(key)) continue;
        seen.add(key);
        byDiff[job.d].push(q);
      }
    }
  }

  return { questions: [...byDiff.easy, ...byDiff.medium, ...byDiff.hard], skipped: [...skipped] };
}

/** Regenerates ONE question with the same type, difficulty and subtopic. */
export async function regenerateOne(input: {
  context: string;
  subtopics: QcSubtopic[];
  hasDiagrams: boolean;
  type: QuestionType;
  difficulty: QcDifficulty;
  topic: string | null;
  includeExplanations: boolean;
  avoid: string[];
  deadline: number;
  usage: Usage;
}): Promise<ValidQuestion | null> {
  const names = input.subtopics.map((s) => s.name);
  let idx = input.topic ? names.findIndex((n) => n === input.topic) : -1;
  const share = idx >= 0 ? [idx] : names.map((_, i) => i);
  if (idx < 0) idx = 0;
  const avoidKeys = new Set(input.avoid.map(questionKey));
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callJson({
      system: GENERATE_SYSTEM,
      text: generateUser({
        context: input.context, difficulty: input.difficulty, n: 1, types: [input.type], allowed: [input.type],
        explain: input.includeExplanations, notes: notesFor(input.subtopics, share),
        avoid: input.avoid.slice(-12).map((q) => q.slice(0, 70)),
      }),
      maxOutputTokens: maxTokensFor(2, input.includeExplanations),
      deadline: input.deadline,
      offset: attempt,
      accept: (d) => itemsOf(d).length > 0,
    });
    input.usage.add(r);
    for (const item of itemsOf(r.data)) {
      const q = validateItem(item, {
        difficulty: input.difficulty, allowedTypes: [input.type], subtopics: names,
        hasDiagrams: input.hasDiagrams, includeExplanations: input.includeExplanations,
      });
      if (q && !avoidKeys.has(questionKey(q.question_text))) return { ...q, topic: q.topic ?? input.topic };
    }
  }
  return null;
}
