"use client";

import { useState } from "react";
import { Eye, EyeOff, Lightbulb, Loader2, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { OABadge, OACard } from "@/components/ui";
import { DIFFICULTY_LABELS, TYPE_LABELS, type QcQuestion } from "@/lib/question-creator/constants";
import { DIFF_TONE, LETTERS, answerText, isMatch } from "./format";
import { QuestionEditor } from "./QuestionEditor";
import { qcApi } from "./api";

export function QuestionCard({ q, showAnswers, showExplanations, onChange, onDelete }: {
  q: QcQuestion;
  showAnswers: boolean;
  showExplanations: boolean;
  onChange: (q: QcQuestion) => void;
  onDelete: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [answer, setAnswer] = useState<boolean | null>(null);
  const [expl, setExpl] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<"regen" | "delete" | null>(null);
  const [error, setError] = useState("");
  const answerOn = answer ?? showAnswers;
  const explOn = expl ?? showExplanations;
  const opts = Array.isArray(q.options) ? q.options : [];
  const correct = new Set(typeof q.correct_answer === "number" ? [q.correct_answer] : Array.isArray(q.correct_answer) && q.question_type === "msq" ? q.correct_answer : []);

  async function regenerate() {
    setBusy("regen");
    setError("");
    try {
      const { question } = await qcApi.regenerateQuestion(q.id);
      onChange(question);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!confirm(`Delete question ${q.question_number}?`)) return;
    setBusy("delete");
    try {
      await qcApi.deleteQuestion(q.id);
      onDelete(q.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  return (
    <OACard style={{ padding: "16px 18px" }}>
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        <span className="font-bold text-[13px] mr-1" style={{ fontFamily: "var(--font-mono)", color: "var(--ink-900)" }}>Q{q.question_number}</span>
        <OABadge tone={DIFF_TONE[q.difficulty]}>{DIFFICULTY_LABELS[q.difficulty]}</OABadge>
        <OABadge tone="cobalt">{TYPE_LABELS[q.question_type]}</OABadge>
        {q.topic && <OABadge tone="neutral">{q.topic}</OABadge>}
        {q.marks !== null && <span className="ml-auto text-[12px]" style={{ fontFamily: "var(--font-mono)", color: "var(--fg-muted)" }}>[{q.marks} {q.marks === 1 ? "mark" : "marks"}]</span>}
      </div>

      {editing ? (
        <QuestionEditor q={q} onCancel={() => setEditing(false)} onSaved={(n) => { onChange(n); setEditing(false); }} />
      ) : (
        <>
          <p className="text-[15px] whitespace-pre-line" style={{ color: "var(--ink-900)" }}>{q.question_text}</p>

          {opts.length > 0 && (
            <ol className="mt-2.5 flex flex-col gap-1.5">
              {opts.map((o, i) => {
                const hit = answerOn && correct.has(i);
                return (
                  <li key={i} className="flex items-start gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[14px]"
                    style={{ background: hit ? "var(--success-bg)" : "var(--surface)", border: `1px solid ${hit ? "var(--success)" : "var(--line-200)"}` }}>
                    <span className="font-mono text-[12px] pt-0.5" style={{ color: "var(--fg-muted)" }}>{q.question_type === "seq" ? `${i + 1}.` : LETTERS[i]}</span>
                    <span>{o}</span>
                  </li>
                );
              })}
            </ol>
          )}

          {isMatch(q.options) && (
            <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1 text-[14px]">
              <p className="qc-label">Column A</p><p className="qc-label">Column B</p>
              {q.options.left.map((l, i) => (
                <div key={i} className="contents">
                  <p>{i + 1}. {l}</p>
                  <p>{LETTERS[i]}. {(q.options as { right: string[] }).right[i]}</p>
                </div>
              ))}
            </div>
          )}

          {answerOn && (
            <p className="mt-2.5 text-[13.5px] rounded-[var(--r-md)] px-2.5 py-1.5" style={{ background: "var(--success-bg)", color: "var(--success-tx)" }}>
              <b>Answer:</b> <span className="whitespace-pre-line">{answerText(q)}</span>
            </p>
          )}
          {explOn && q.explanation && (
            <p className="mt-2 text-[13.5px] flex items-start gap-1.5 whitespace-pre-line" style={{ color: "var(--ink-700)" }}>
              <Lightbulb size={15} className="shrink-0 mt-0.5" style={{ color: "var(--gold-500)" }} /> {q.explanation}
            </p>
          )}

          {error && <p role="alert" className="mt-2 text-[13px]" style={{ color: "var(--danger)" }}>{error}</p>}
          <div className="flex flex-wrap gap-1.5 mt-3">
            <button className="qc-chip" onClick={() => setAnswer(!answerOn)}>{answerOn ? <EyeOff size={13} /> : <Eye size={13} />} {answerOn ? "Hide" : "Preview"} answer</button>
            {q.explanation && <button className="qc-chip" onClick={() => setExpl(!explOn)}><Lightbulb size={13} /> {explOn ? "Hide" : "Show"} explanation</button>}
            <button className="qc-chip" onClick={() => setEditing(true)} disabled={busy !== null}><Pencil size={13} /> Edit</button>
            <button className="qc-chip" onClick={regenerate} disabled={busy !== null}>
              {busy === "regen" ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Regenerate
            </button>
            <button className="qc-chip qc-chip-danger" onClick={remove} disabled={busy !== null} aria-label={`Delete question ${q.question_number}`}><Trash2 size={13} /></button>
          </div>
        </>
      )}
    </OACard>
  );
}
