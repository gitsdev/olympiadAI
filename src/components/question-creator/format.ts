import type { MatchOptions, QcQuestion } from "@/lib/question-creator/constants";

export const LETTERS = ["A", "B", "C", "D", "E", "F"];
export const DIFF_TONE = { easy: "green", medium: "amber", hard: "red" } as const;

export function isMatch(o: QcQuestion["options"]): o is MatchOptions {
  return !!o && !Array.isArray(o) && Array.isArray((o as MatchOptions).left);
}

/** The correct answer as readable text. */
export function answerText(q: QcQuestion): string {
  const a = q.correct_answer;
  const opts = Array.isArray(q.options) ? q.options : [];
  switch (q.question_type) {
    case "mcq": case "odd": case "case": case "diagram": case "ar":
      return typeof a === "number" ? `${LETTERS[a]}. ${opts[a] ?? ""}` : "";
    case "msq":
      return Array.isArray(a) ? a.map((i) => `${LETTERS[i]}. ${opts[i] ?? ""}`).join("; ") : "";
    case "seq":
      return Array.isArray(a) ? a.map((i) => opts[i]).join(" → ") : "";
    case "match":
      return isMatch(q.options) && Array.isArray(a)
        ? q.options.left.map((l, i) => `${l} → ${(q.options as MatchOptions).right[a[i]] ?? "?"}`).join("; ")
        : "";
    case "tf":
      return a === true ? "True" : "False";
    default:
      return String(a ?? "").replaceAll("|", " / ");
  }
}
