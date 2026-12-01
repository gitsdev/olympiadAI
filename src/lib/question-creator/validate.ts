// Turns the compact items the model returns into stored questions, rejecting
// anything malformed. Pure (no I/O) so it is unit-tested directly.
//
// Token-saving output format (see prompts.ts). The model never writes answer
// indexes for choice/ordering types: it lists the correct option(s) FIRST or
// items in the CORRECT order, and the server shuffles and records the key.
// That is shorter, and removes the classic "wrong index" answer-key error.
//
//   { t, s, x, o?, a?, c?, l?, r?, as?, rs?, e? }
//   t  type code           s  subtopic index        x  question text
//   o  options/items       a  answer (tf/fib/num/short/long, ar index)
//   c  msq: how many leading options are correct
//   l/r  match: left items and their partners, aligned (l[i] ↔ r[i])
//   as/rs  assertion / reason        e  explanation (only when requested)

import { AR_OPTIONS, type QcDifficulty, type QuestionType, QUESTION_TYPES } from "./constants";

export interface ValidQuestion {
  question_type: QuestionType;
  difficulty: QcDifficulty;
  topic: string | null;
  question_text: string;
  options: string[] | { left: string[]; right: string[] } | null;
  correct_answer: number | number[] | boolean | string;
  explanation: string | null;
  marks: number;
}

export type Rng = () => number;

const MAX_Q = 2500;
const MAX_OPT = 300;

function str(v: unknown, max = MAX_OPT): string {
  if (typeof v !== "string" && typeof v !== "number") return "";
  return String(v).replace(/\\[()[\]]/g, "").replace(/[ \t]+/g, " ").trim().slice(0, max);
}

function strList(v: unknown, min: number, max: number): string[] | null {
  if (!Array.isArray(v) || v.length < min || v.length > max) return null;
  const list = v.map((x) => str(x));
  if (list.some((x) => !x)) return null;
  if (new Set(list.map((x) => x.toLowerCase())).size !== list.length) return null;
  return list;
}

/** Fisher–Yates; returns the permutation (perm[newIndex] = oldIndex). */
export function shuffledOrder(n: number, rng: Rng): number[] {
  const perm = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  return perm;
}

/** Default marks, set server-side so the model spends no tokens on them. */
export function defaultMarks(t: QuestionType, d: QcDifficulty): number {
  const base: Record<QuestionType, number> = {
    mcq: 1, msq: 2, tf: 1, fib: 1, match: 2, ar: 2, odd: 1, seq: 2,
    short: 2, long: 5, num: 3, case: 2, diagram: 2,
  };
  return base[t] + (d === "hard" && t !== "long" ? 1 : 0);
}

function toBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "true" || s === "t") return true;
    if (s === "false" || s === "f") return false;
  }
  return null;
}

export interface ValidateContext {
  difficulty: QcDifficulty;
  allowedTypes: readonly QuestionType[];
  subtopics: readonly string[];
  hasDiagrams: boolean;
  includeExplanations: boolean;
  rng?: Rng;
}

export function validateItem(item: unknown, ctx: ValidateContext): ValidQuestion | null {
  if (!item || typeof item !== "object") return null;
  const r = item as Record<string, unknown>;
  const rng = ctx.rng ?? Math.random;
  const t = str(r.t, 12).toLowerCase() as QuestionType;
  if (!(QUESTION_TYPES as readonly string[]).includes(t) || !ctx.allowedTypes.includes(t)) return null;
  if (t === "diagram" && !ctx.hasDiagrams) return null;

  const sIdx = typeof r.s === "number" ? r.s : Number(r.s);
  const topic = Number.isInteger(sIdx) && ctx.subtopics[sIdx] ? ctx.subtopics[sIdx] : null;
  const e = ctx.includeExplanations ? str(r.e, 2000) || null : null;
  let x = str(r.x, MAX_Q);
  const base = { question_type: t, difficulty: ctx.difficulty, topic, explanation: e, marks: defaultMarks(t, ctx.difficulty) };

  switch (t) {
    case "mcq": case "odd": case "case": case "diagram": {
      // o[0] is the correct option.
      const o = strList(r.o, 4, 4);
      if (!x || !o) return null;
      const perm = shuffledOrder(4, rng);
      return { ...base, question_text: x, options: perm.map((i) => o[i]), correct_answer: perm.indexOf(0) };
    }
    case "msq": {
      // The first c options are correct.
      const o = strList(r.o, 4, 5);
      const c = typeof r.c === "number" ? r.c : Number(r.c);
      if (!x || !o || !Number.isInteger(c) || c < 2 || c >= o.length) return null;
      const perm = shuffledOrder(o.length, rng);
      const correct = perm.map((old, idx) => (old < c ? idx : -1)).filter((i) => i >= 0);
      return { ...base, question_text: x, options: perm.map((i) => o[i]), correct_answer: correct };
    }
    case "seq": {
      // o is in the correct order. Stored shuffled; answer = indexes in correct order.
      const o = strList(r.o, 3, 6);
      if (!x || !o) return null;
      const perm = shuffledOrder(o.length, rng);
      if (perm.every((v, i) => v === i)) perm.push(perm.shift()!); // never show it already solved
      const answer = o.map((_, k) => perm.indexOf(k));
      return { ...base, question_text: x, options: perm.map((i) => o[i]), correct_answer: answer };
    }
    case "match": {
      const l = strList(r.l, 3, 6);
      const rt = strList(r.r, 3, 6);
      if (!l || !rt || l.length !== rt.length) return null;
      if (!x) x = "Match the items in Column A with Column B.";
      const perm = shuffledOrder(rt.length, rng);
      if (perm.every((v, i) => v === i)) perm.push(perm.shift()!);
      const right = perm.map((i) => rt[i]);
      return { ...base, question_text: x, options: { left: l, right }, correct_answer: l.map((_, i) => perm.indexOf(i)) };
    }
    case "ar": {
      const as = str(r.as, 800);
      const rs = str(r.rs, 800);
      const a = typeof r.a === "number" ? r.a : Number(r.a);
      if (!as || !rs || !Number.isInteger(a) || a < 0 || a > 3) return null;
      return {
        ...base,
        question_text: `Assertion (A): ${as}\nReason (R): ${rs}`,
        options: [...AR_OPTIONS],
        correct_answer: a,
      };
    }
    case "tf": {
      const a = toBool(r.a);
      if (!x || a === null) return null;
      return { ...base, question_text: x, options: null, correct_answer: a };
    }
    case "fib": {
      const a = str(r.a, 200);
      if (!x || !a) return null;
      if (!/_{2,}/.test(x)) return null; // must contain a visible blank
      x = x.replace(/_{2,}/g, "______");
      return { ...base, question_text: x, options: null, correct_answer: a };
    }
    case "num": {
      const a = str(r.a, 200);
      if (!x || !a || !/\d/.test(a)) return null;
      return { ...base, question_text: x, options: null, correct_answer: a };
    }
    case "short": case "long": {
      const a = str(r.a, t === "long" ? 3000 : 800);
      if (!x || !a) return null;
      return { ...base, question_text: x, options: null, correct_answer: a };
    }
  }
  return null;
}

function isPermutation(a: unknown, n: number): a is number[] {
  return Array.isArray(a) && a.length === n && new Set(a).size === n && a.every((v) => Number.isInteger(v) && v >= 0 && v < n);
}

/**
 * Validates a student's edit of a question (text, options, answer) against
 * its type. Returns the cleaned values or an error message.
 */
export function validateEdit(
  type: QuestionType,
  e: { question_text: string; options: unknown; correct_answer: unknown; explanation: string | null; marks: number | null },
): { ok: true; value: Omit<ValidQuestion, "question_type" | "difficulty" | "topic" | "marks"> & { marks: number | null } } | { ok: false; error: string } {
  const text = str(e.question_text, MAX_Q);
  if (!text) return { ok: false, error: "The question can't be empty." };
  const explanation = e.explanation ? str(e.explanation, 2000) || null : null;
  const marks = e.marks === null ? null : Number.isInteger(e.marks) && e.marks >= 0 && e.marks <= 20 ? e.marks : NaN;
  if (Number.isNaN(marks)) return { ok: false, error: "Marks must be a whole number from 0 to 20." };
  const a = e.correct_answer;
  const base = { question_text: text, explanation, marks };
  switch (type) {
    case "mcq": case "odd": case "case": case "diagram": case "ar": {
      const o = strList(e.options, 2, 6);
      if (!o) return { ok: false, error: "Each option must be filled in and different." };
      if (!Number.isInteger(a) || (a as number) < 0 || (a as number) >= o.length) return { ok: false, error: "Pick the correct option." };
      return { ok: true, value: { ...base, options: o, correct_answer: a as number } };
    }
    case "msq": {
      const o = strList(e.options, 3, 6);
      if (!o) return { ok: false, error: "Each option must be filled in and different." };
      if (!Array.isArray(a) || !a.length || new Set(a).size !== a.length || a.some((v) => !Number.isInteger(v) || v < 0 || v >= o.length)) {
        return { ok: false, error: "Pick at least one correct option." };
      }
      return { ok: true, value: { ...base, options: o, correct_answer: [...(a as number[])].sort((x, y) => x - y) } };
    }
    case "seq": {
      const o = strList(e.options, 3, 6);
      if (!o) return { ok: false, error: "Each item must be filled in and different." };
      if (!isPermutation(a, o.length)) return { ok: false, error: "Set the correct order for every item." };
      return { ok: true, value: { ...base, options: o, correct_answer: a } };
    }
    case "match": {
      const opt = e.options as { left?: unknown; right?: unknown } | null;
      const l = strList(opt?.left, 2, 6);
      const r = strList(opt?.right, 2, 6);
      if (!l || !r || l.length !== r.length) return { ok: false, error: "Both columns need the same number of different items." };
      if (!isPermutation(a, l.length)) return { ok: false, error: "Each item in Column A needs exactly one match." };
      return { ok: true, value: { ...base, options: { left: l, right: r }, correct_answer: a } };
    }
    case "tf":
      if (typeof a !== "boolean") return { ok: false, error: "Choose True or False." };
      return { ok: true, value: { ...base, options: null, correct_answer: a } };
    case "fib": case "num": case "short": case "long": {
      const ans = str(a, 3000);
      if (!ans) return { ok: false, error: "The answer can't be empty." };
      if (type === "fib" && !/_{2,}/.test(text)) return { ok: false, error: "Add a blank (____) to the question." };
      return { ok: true, value: { ...base, options: null, correct_answer: ans } };
    }
  }
}

/** Normalised text used to detect duplicate / near-identical questions. */
export function questionKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").slice(0, 40).join(" ");
}

/** Accepts {q:[…]}, a bare array, or any object holding one array. */
export function itemsOf(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    const arr = Object.values(parsed as Record<string, unknown>).find(Array.isArray);
    if (arr) return arr as unknown[];
  }
  return [];
}

/** Lenient JSON parse: strips code fences; returns null if unparseable. */
export function parseJson(text: string): unknown {
  const s = text.replace(/```(?:json)?/g, "").trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    const start = s.search(/[[{]/);
    const end = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
    if (start >= 0 && end > start) {
      try { return JSON.parse(s.slice(start, end + 1)); } catch { /* fall through */ }
    }
    return null;
  }
}
