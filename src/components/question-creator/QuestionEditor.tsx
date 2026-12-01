"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, X } from "lucide-react";
import { OAButton } from "@/components/ui";
import type { MatchOptions, QcQuestion } from "@/lib/question-creator/constants";
import { shuffledOrder } from "@/lib/question-creator/validate";
import { LETTERS, isMatch } from "./format";
import { qcApi } from "./api";

const CHOICE = new Set(["mcq", "odd", "case", "diagram", "ar"]);

/** Inline editor. Ordering/matching are edited in their CORRECT form and re-shuffled on save. */
export function QuestionEditor({ q, onSaved, onCancel }: { q: QcQuestion; onSaved: (q: QcQuestion) => void; onCancel: () => void }) {
  const t = q.question_type;
  const opts = Array.isArray(q.options) ? q.options : [];
  const [text, setText] = useState(q.question_text);
  const [options, setOptions] = useState<string[]>(
    t === "seq" && Array.isArray(q.correct_answer) ? (q.correct_answer as number[]).map((i) => opts[i]) : opts,
  );
  const [pairs, setPairs] = useState<[string, string][]>(
    isMatch(q.options) && Array.isArray(q.correct_answer)
      ? q.options.left.map((l, i) => [l, (q.options as MatchOptions).right[(q.correct_answer as number[])[i]] ?? ""])
      : [],
  );
  const [single, setSingle] = useState<number>(typeof q.correct_answer === "number" ? q.correct_answer : 0);
  const [multi, setMulti] = useState<number[]>(t === "msq" && Array.isArray(q.correct_answer) ? q.correct_answer : []);
  const [bool, setBool] = useState<boolean>(q.correct_answer === true);
  const [answer, setAnswer] = useState(typeof q.correct_answer === "string" ? q.correct_answer : "");
  const [explanation, setExplanation] = useState(q.explanation ?? "");
  const [marks, setMarks] = useState(q.marks);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function build(): Pick<QcQuestion, "options" | "correct_answer"> {
    if (CHOICE.has(t)) return { options, correct_answer: single };
    if (t === "msq") return { options, correct_answer: multi };
    if (t === "tf") return { options: null, correct_answer: bool };
    if (t === "seq") {
      const perm = shuffledOrder(options.length, Math.random);
      if (perm.every((v, i) => v === i)) perm.push(perm.shift()!);
      return { options: perm.map((i) => options[i]), correct_answer: options.map((_, k) => perm.indexOf(k)) };
    }
    if (t === "match") {
      const perm = shuffledOrder(pairs.length, Math.random);
      if (perm.every((v, i) => v === i)) perm.push(perm.shift()!);
      return {
        options: { left: pairs.map((p) => p[0]), right: perm.map((i) => pairs[i][1]) },
        correct_answer: pairs.map((_, i) => perm.indexOf(i)),
      };
    }
    return { options: null, correct_answer: answer };
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      const { question } = await qcApi.updateQuestion(q.id, {
        question_text: text, ...build(), explanation: explanation.trim() || null, marks,
      });
      onSaved(question);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const move = (i: number, d: -1 | 1) => {
    const next = [...options];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setOptions(next);
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className="qc-label" htmlFor={`qt-${q.id}`}>Question</label>
        <textarea id={`qt-${q.id}`} className="qc-input" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </div>

      {(CHOICE.has(t) || t === "msq") && (
        <div className="flex flex-col gap-2">
          <span className="qc-label">Options — tick the correct {t === "msq" ? "ones" : "one"}</span>
          {options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                type={t === "msq" ? "checkbox" : "radio"} name={`c-${q.id}`} aria-label={`Option ${LETTERS[i]} is correct`}
                checked={t === "msq" ? multi.includes(i) : single === i}
                onChange={() => (t === "msq" ? setMulti(multi.includes(i) ? multi.filter((x) => x !== i) : [...multi, i]) : setSingle(i))}
                className="size-4 shrink-0"
              />
              <span className="text-[12px] font-mono w-4">{LETTERS[i]}</span>
              <input className="qc-input" value={o} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} disabled={t === "ar"} />
            </div>
          ))}
        </div>
      )}

      {t === "seq" && (
        <div className="flex flex-col gap-2">
          <span className="qc-label">Items in the correct order</span>
          {options.map((o, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <span className="text-[12px] font-mono w-5">{i + 1}.</span>
              <input className="qc-input" value={o} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} />
              <button type="button" className="qc-chip" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp size={13} /></button>
              <button type="button" className="qc-chip" disabled={i === options.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown size={13} /></button>
            </div>
          ))}
        </div>
      )}

      {t === "match" && (
        <div className="flex flex-col gap-2">
          <span className="qc-label">Correct pairs (Column A → Column B)</span>
          {pairs.map((p, i) => (
            <div key={i} className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-1.5">
              <input className="qc-input" aria-label={`Column A item ${i + 1}`} value={p[0]} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))} />
              <span>→</span>
              <input className="qc-input" aria-label={`Column B item ${i + 1}`} value={p[1]} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? [x[0], e.target.value] : x)))} />
              <button type="button" className="qc-chip" disabled={pairs.length <= 2} onClick={() => setPairs(pairs.filter((_, j) => j !== i))} aria-label="Remove pair"><X size={13} /></button>
            </div>
          ))}
          {pairs.length < 6 && <button type="button" className="qc-chip self-start" onClick={() => setPairs([...pairs, ["", ""]])}><Plus size={13} /> Add pair</button>}
        </div>
      )}

      {t === "tf" && (
        <div className="flex gap-2">
          <button type="button" className="qc-chip" aria-pressed={bool} onClick={() => setBool(true)}>True</button>
          <button type="button" className="qc-chip" aria-pressed={!bool} onClick={() => setBool(false)}>False</button>
        </div>
      )}

      {["fib", "num", "short", "long"].includes(t) && (
        <div>
          <label className="qc-label" htmlFor={`qa-${q.id}`}>Correct answer{t === "fib" ? " (separate alternatives with |)" : ""}</label>
          {t === "short" || t === "long"
            ? <textarea id={`qa-${q.id}`} className="qc-input" rows={t === "long" ? 5 : 3} value={answer} onChange={(e) => setAnswer(e.target.value)} />
            : <input id={`qa-${q.id}`} className="qc-input" value={answer} onChange={(e) => setAnswer(e.target.value)} />}
        </div>
      )}

      <div>
        <label className="qc-label" htmlFor={`qe-${q.id}`}>Explanation</label>
        <textarea id={`qe-${q.id}`} className="qc-input" rows={2} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
      </div>
      {marks !== null && (
        <div className="max-w-[120px]">
          <label className="qc-label" htmlFor={`qm-${q.id}`}>Marks</label>
          <input id={`qm-${q.id}`} type="number" min={0} max={20} className="qc-input" value={marks} onChange={(e) => setMarks(Math.max(0, Math.min(20, Math.floor(Number(e.target.value) || 0))))} />
        </div>
      )}

      {error && <p role="alert" className="text-[13px]" style={{ color: "var(--danger)" }}>{error}</p>}
      <div className="flex gap-2">
        <OAButton size="sm" onClick={save} disabled={busy}>{busy && <Loader2 className="animate-spin" />} Save</OAButton>
        <OAButton size="sm" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</OAButton>
      </div>
    </div>
  );
}
