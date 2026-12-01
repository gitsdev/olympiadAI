// Grading for Question Creator practice. Client-safe and pure.
// Short/long answers are self-assessed (the student compares with the model
// answer), which costs no AI tokens.

import type { QcQuestion } from "./constants";

export type QcResponse = number | number[] | boolean | string | null;

export const SELF_ASSESSED = new Set(["short", "long"]);

function norm(s: string): string {
  return s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}.]+/gu, " ").trim();
}

/** First number in a string; supports "3/4", "1,200", "-2.5", "2 1/2" not supported. */
export function firstNumber(s: string): number | null {
  const frac = s.match(/(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
  if (frac && Number(frac[2]) !== 0) return Number(frac[1]) / Number(frac[2]);
  const m = s.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function sameList(a: unknown, b: unknown): boolean {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

/** true/false for auto-graded types; null when the response is missing. */
export function isCorrect(q: Pick<QcQuestion, "question_type" | "correct_answer">, r: QcResponse): boolean | null {
  if (r === null || r === undefined || r === "") return null;
  const a = q.correct_answer;
  switch (q.question_type) {
    case "mcq": case "odd": case "case": case "diagram": case "ar":
      return r === a;
    case "tf":
      return r === a;
    case "msq":
      return Array.isArray(r) && Array.isArray(a) && sameList([...r].sort(), [...a].sort());
    case "match": case "seq":
      return sameList(r, a);
    case "fib": {
      const given = norm(String(r));
      return String(a).split("|").some((alt) => norm(alt) === given);
    }
    case "num": {
      const want = firstNumber(String(a));
      const got = firstNumber(String(r));
      if (want === null || got === null) return norm(String(r)) === norm(String(a));
      return Math.abs(want - got) <= Math.max(1e-9, Math.abs(want) * 0.005);
    }
    case "short": case "long":
      return typeof r === "boolean" ? r : null; // self-assessed: true = "I got it"
  }
  return null;
}
