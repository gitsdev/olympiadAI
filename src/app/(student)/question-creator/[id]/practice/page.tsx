"use client";

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDown, ArrowLeft, ArrowUp, Check, ChevronLeft, ChevronRight, Flag, Lightbulb, Loader2, RotateCcw, Send, Trophy, X,
} from "lucide-react";
import { AppShell } from "@/components/layout";
import { OABadge, OAButton, OACard, OARing } from "@/components/ui";
import { qcApi } from "@/components/question-creator/api";
import { DIFF_TONE, LETTERS, answerText, isMatch } from "@/components/question-creator/format";
import { DIFFICULTY_LABELS, TYPE_LABELS, type QcQuestion, type QcSession } from "@/lib/question-creator/constants";
import { SELF_ASSESSED, isCorrect, type QcResponse } from "@/lib/question-creator/grade";
import { recordQcPractice } from "@/actions/question-creator";
import { cn } from "@/lib/utils";

type Phase = "quiz" | "results";

function AnswerInput({ q, value, onChange }: { q: QcQuestion; value: QcResponse; onChange: (v: QcResponse) => void }) {
  const opts = Array.isArray(q.options) ? q.options : [];
  const t = q.question_type;
  const choice = "w-full text-left flex items-start gap-2.5 rounded-[var(--r-md)] border-[1.5px] px-3 py-2.5 text-[14.5px] cursor-pointer transition-colors";
  const sel = (on: boolean) => ({ borderColor: on ? "var(--cobalt-400)" : "var(--line-300)", background: on ? "var(--cobalt-50)" : "var(--surface)" });

  if (["mcq", "odd", "case", "diagram", "ar"].includes(t)) {
    return (
      <div className="flex flex-col gap-2" role="radiogroup">
        {opts.map((o, i) => (
          <button key={i} role="radio" aria-checked={value === i} className={choice} style={sel(value === i)} onClick={() => onChange(i)}>
            <span className="font-mono text-[12.5px] font-bold">{LETTERS[i]}</span><span>{o}</span>
          </button>
        ))}
      </div>
    );
  }
  if (t === "msq") {
    const cur = Array.isArray(value) ? value : [];
    return (
      <div className="flex flex-col gap-2">
        <p className="text-[12.5px]" style={{ color: "var(--fg-muted)" }}>Select all that are correct.</p>
        {opts.map((o, i) => {
          const on = cur.includes(i);
          return (
            <button key={i} role="checkbox" aria-checked={on} className={choice} style={sel(on)}
              onClick={() => onChange(on ? cur.filter((x) => x !== i) : [...cur, i])}>
              <span className="font-mono text-[12.5px] font-bold">{on ? "☑" : "☐"} {LETTERS[i]}</span><span>{o}</span>
            </button>
          );
        })}
      </div>
    );
  }
  if (t === "tf") {
    return (
      <div className="grid grid-cols-2 gap-2">
        {[true, false].map((b) => (
          <button key={String(b)} className={cn(choice, "justify-center font-semibold")} style={sel(value === b)} onClick={() => onChange(b)} aria-pressed={value === b}>
            {b ? "True" : "False"}
          </button>
        ))}
      </div>
    );
  }
  if (t === "seq") {
    const order = Array.isArray(value) && value.length === opts.length ? value : opts.map((_, i) => i);
    const move = (i: number, d: -1 | 1) => {
      const n = [...order];
      [n[i], n[i + d]] = [n[i + d], n[i]];
      onChange(n);
    };
    return (
      <div className="flex flex-col gap-2">
        <p className="text-[12.5px]" style={{ color: "var(--fg-muted)" }}>Use the arrows to put these in the correct order.</p>
        {order.map((oi, i) => (
          <div key={oi} className="flex items-center gap-2 rounded-[var(--r-md)] border px-3 py-2" style={{ borderColor: "var(--line-300)" }}>
            <span className="font-mono text-[12.5px] w-5">{i + 1}.</span>
            <span className="flex-1 text-[14.5px]">{opts[oi]}</span>
            <button className="qc-chip" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp size={13} /></button>
            <button className="qc-chip" disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown size={13} /></button>
          </div>
        ))}
        {!Array.isArray(value) && <button className="qc-chip self-start" onClick={() => onChange(order)}><Check size={13} /> This order is right</button>}
      </div>
    );
  }
  if (t === "match" && isMatch(q.options)) {
    const { left, right } = q.options;
    const cur = Array.isArray(value) && value.length === left.length ? value : left.map(() => -1);
    return (
      <div className="flex flex-col gap-2">
        {left.map((l, i) => (
          <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr] items-center gap-2">
            <span className="text-[14.5px]">{i + 1}. {l}</span>
            <select className="qc-input" aria-label={`Match for ${l}`} value={cur[i]}
              onChange={(e) => { const n = [...cur]; n[i] = Number(e.target.value); onChange(n); }}>
              <option value={-1}>Choose…</option>
              {right.map((r, j) => <option key={j} value={j}>{LETTERS[j]}. {r}</option>)}
            </select>
          </div>
        ))}
      </div>
    );
  }
  if (t === "short" || t === "long") {
    return (
      <div>
        <textarea className="qc-input" rows={t === "long" ? 6 : 3} placeholder="Write your answer…" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} />
        <p className="text-[12px] mt-1" style={{ color: "var(--fg-muted)" }}>You&apos;ll compare your answer with the model answer after submitting.</p>
      </div>
    );
  }
  return (
    <input className="qc-input" placeholder={t === "num" ? "Your answer (with unit if needed)" : "Type the missing word(s)"}
      value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} inputMode={t === "num" ? "decimal" : undefined} />
  );
}

/** Match responses count as answered only when every row is filled. */
function answered(q: QcQuestion, v: QcResponse): boolean {
  if (v === null || v === undefined || v === "") return false;
  if (Array.isArray(v)) return q.question_type === "match" ? v.every((x) => x >= 0) : v.length > 0;
  return true;
}

export default function QuestionCreatorPracticePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [session, setSession] = useState<QcSession | null>(null);
  const [questions, setQuestions] = useState<QcQuestion[]>([]);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<Phase>("quiz");
  const [idx, setIdx] = useState(0);
  const [responses, setResponses] = useState<Record<string, QcResponse>>({});
  const [review, setReview] = useState<Set<string>>(new Set());
  const [self, setSelf] = useState<Record<string, boolean>>({});
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [seconds, setSeconds] = useState(0);
  const [onlyWrong, setOnlyWrong] = useState(false);

  useEffect(() => {
    qcApi.get(id).then((r) => { setSession(r.session); setQuestions(r.questions); })
      .catch((e) => setError((e as Error).message));
  }, [id]);

  const results = useMemo(() => questions.map((q) => {
    const r = responses[q.id] ?? null;
    const self_ = SELF_ASSESSED.has(q.question_type);
    const ok = self_ ? (q.id in self ? self[q.id] : null) : (isCorrect(q, r) ?? false);
    return { q, r, self: self_, ok };
  }), [questions, responses, self]);

  const auto = results.filter((x) => !x.self);
  const autoCorrect = auto.filter((x) => x.ok === true).length;
  const graded = results.filter((x) => x.ok !== null);
  const correct = results.filter((x) => x.ok === true).length;
  const pct = graded.length ? Math.round((correct / graded.length) * 100) : 0;

  function submit() {
    const unanswered = questions.filter((q) => !answered(q, responses[q.id] ?? null)).length;
    if (unanswered && !confirm(`${unanswered} question${unanswered > 1 ? "s are" : " is"} unanswered. Submit anyway?`)) return;
    const secs = Math.round((Date.now() - startedAt) / 1000);
    setSeconds(secs);
    setPhase("results");
    // Track only auto-graded questions in the shared performance tables.
    recordQcPractice({ sessionId: id, correct: autoCorrect, graded: auto.length, seconds: secs }).catch(() => undefined);
  }

  function retake() {
    setResponses({});
    setReview(new Set());
    setSelf({});
    setIdx(0);
    setStartedAt(Date.now());
    setOnlyWrong(false);
    setPhase("quiz");
  }

  const q = questions[idx];
  const title = session?.title ?? "Practice";

  if (error) {
    return (
      <AppShell title="Practice" subtitle="Question Creator">
        <div className="max-w-[760px] mx-auto px-4 py-8"><p role="alert" style={{ color: "var(--danger)" }}>{error}</p></div>
      </AppShell>
    );
  }
  if (!session) {
    return <AppShell title="Practice" subtitle="Question Creator"><div className="p-8"><Loader2 className="animate-spin" /></div></AppShell>;
  }
  if (!questions.length) {
    return (
      <AppShell title={title} subtitle="Practice">
        <div className="max-w-[760px] mx-auto px-4 py-8 flex flex-col gap-3">
          <p>This set has no questions yet.</p>
          <Link href={`/question-creator/${id}`}><OAButton>Back to the set</OAButton></Link>
        </div>
      </AppShell>
    );
  }

  /* ── Results & review ── */
  if (phase === "results") {
    const shown = onlyWrong ? results.filter((x) => x.ok !== true) : results;
    return (
      <AppShell title={title} subtitle="Your results">
        <div className="max-w-[820px] mx-auto px-4 sm:px-7 py-6 pb-12 flex flex-col gap-4">
          <OACard className="flex flex-col sm:flex-row items-center gap-5" style={{ padding: "20px 22px" }}>
            <OARing value={pct} size={110} stroke={10}>
              <span className="font-bold text-[26px]" style={{ fontFamily: "var(--font-mono)" }}>{pct}%</span>
            </OARing>
            <div className="flex-1 text-center sm:text-left">
              <p className="font-bold text-[20px] flex items-center gap-2 justify-center sm:justify-start" style={{ fontFamily: "var(--font-display)" }}>
                <Trophy size={20} style={{ color: "var(--gold-500)" }} /> {correct} / {graded.length} correct
              </p>
              <p className="text-[13px] mt-1" style={{ color: "var(--fg-muted)" }}>
                Time: {Math.floor(seconds / 60)}m {seconds % 60}s
                {results.some((x) => x.self && x.ok === null) ? " · Check your written answers below to add them to your score." : ""}
              </p>
              <div className="flex flex-wrap gap-2 mt-3 justify-center sm:justify-start">
                <OAButton onClick={retake}><RotateCcw /> Retake</OAButton>
                <button className="qc-chip" aria-pressed={onlyWrong} onClick={() => setOnlyWrong(!onlyWrong)}>Show incorrect only</button>
                <Link href={`/question-creator/${id}`} className="qc-chip"><ArrowLeft size={13} /> Back to set</Link>
              </div>
            </div>
          </OACard>

          {shown.map(({ q: rq, r, self: isSelf, ok }) => (
            <OACard key={rq.id} style={{ padding: "16px 18px", borderLeft: `4px solid ${ok === true ? "var(--success)" : ok === false ? "var(--danger)" : "var(--line-300)"}` }}>
              <div className="flex flex-wrap items-center gap-1.5 mb-2">
                <span className="font-bold text-[13px] font-mono">Q{rq.question_number}</span>
                <OABadge tone={DIFF_TONE[rq.difficulty]}>{DIFFICULTY_LABELS[rq.difficulty]}</OABadge>
                <OABadge tone="cobalt">{TYPE_LABELS[rq.question_type]}</OABadge>
                <span className="ml-auto text-[13px] font-semibold flex items-center gap-1" style={{ color: ok === true ? "var(--success-tx)" : ok === false ? "var(--danger-tx)" : "var(--fg-muted)" }}>
                  {ok === true ? <><Check size={15} /> Correct</> : ok === false ? <><X size={15} /> {r === null ? "Not answered" : "Incorrect"}</> : "Check yourself"}
                </span>
              </div>
              <p className="text-[14.5px] whitespace-pre-line">{rq.question_text}</p>
              {r !== null && (
                <p className="text-[13.5px] mt-2" style={{ color: "var(--ink-700)" }}>
                  <b>Your answer:</b> <span className="whitespace-pre-line">{answerText({ ...rq, correct_answer: r as QcQuestion["correct_answer"] })}</span>
                </p>
              )}
              <p className="text-[13.5px] mt-1 rounded-[var(--r-md)] px-2.5 py-1.5" style={{ background: "var(--success-bg)", color: "var(--success-tx)" }}>
                <b>{isSelf ? "Model answer" : "Correct answer"}:</b> <span className="whitespace-pre-line">{answerText(rq)}</span>
              </p>
              {rq.explanation && (
                <p className="text-[13.5px] mt-2 flex items-start gap-1.5" style={{ color: "var(--ink-700)" }}>
                  <Lightbulb size={15} className="shrink-0 mt-0.5" style={{ color: "var(--gold-500)" }} /> {rq.explanation}
                </p>
              )}
              {isSelf && (
                <div className="flex gap-2 mt-3">
                  <button className="qc-chip" aria-pressed={self[rq.id] === true} onClick={() => setSelf({ ...self, [rq.id]: true })}><Check size={13} /> I got it right</button>
                  <button className="qc-chip" aria-pressed={self[rq.id] === false} onClick={() => setSelf({ ...self, [rq.id]: false })}><X size={13} /> Not quite</button>
                </div>
              )}
            </OACard>
          ))}
        </div>
      </AppShell>
    );
  }

  /* ── Quiz ── */
  const value = responses[q.id] ?? null;
  const flagged = review.has(q.id);
  return (
    <AppShell title={title} subtitle={`Question ${idx + 1} of ${questions.length}`}>
      <div className="max-w-[1000px] mx-auto px-4 sm:px-7 py-6 pb-12 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_240px] gap-5 items-start">
        <OACard style={{ padding: "20px 22px" }}>
          <div className="flex flex-wrap items-center gap-1.5 mb-3">
            <span className="font-bold text-[13px] font-mono">Q{idx + 1}</span>
            <OABadge tone={DIFF_TONE[q.difficulty]}>{DIFFICULTY_LABELS[q.difficulty]}</OABadge>
            <OABadge tone="cobalt">{TYPE_LABELS[q.question_type]}</OABadge>
            {q.marks !== null && <span className="ml-auto text-[12px] font-mono" style={{ color: "var(--fg-muted)" }}>[{q.marks}]</span>}
          </div>
          <p className="text-[16px] whitespace-pre-line mb-4" style={{ color: "var(--ink-900)" }}>{q.question_text}</p>
          <AnswerInput key={q.id} q={q} value={value} onChange={(v) => setResponses({ ...responses, [q.id]: v })} />
          <div className="flex flex-wrap items-center gap-2 mt-5">
            <OAButton variant="ghost" disabled={idx === 0} onClick={() => setIdx(idx - 1)}><ChevronLeft /> Previous</OAButton>
            <button className="qc-chip" aria-pressed={flagged} onClick={() => {
              const n = new Set(review); if (flagged) n.delete(q.id); else n.add(q.id); setReview(n);
            }}><Flag size={13} /> {flagged ? "Marked for review" : "Mark for review"}</button>
            <div className="ml-auto flex gap-2">
              {idx < questions.length - 1
                ? <OAButton onClick={() => setIdx(idx + 1)}>Next <ChevronRight /></OAButton>
                : <OAButton variant="gold" onClick={submit}><Send /> Submit</OAButton>}
            </div>
          </div>
        </OACard>

        <OACard style={{ padding: "16px" }}>
          <p className="qc-label">Questions</p>
          <div className="grid grid-cols-6 lg:grid-cols-5 gap-1.5">
            {questions.map((qq, i) => {
              const a = answered(qq, responses[qq.id] ?? null);
              const f = review.has(qq.id);
              return (
                <button key={qq.id} onClick={() => setIdx(i)} aria-label={`Question ${i + 1}${a ? ", answered" : ""}${f ? ", marked for review" : ""}`}
                  className="h-9 rounded-[var(--r-md)] text-[12.5px] font-mono font-semibold border cursor-pointer"
                  style={{
                    borderColor: i === idx ? "var(--cobalt-400)" : f ? "var(--gold-500)" : "var(--line-300)",
                    background: f ? "var(--warning-bg)" : a ? "var(--cobalt-50)" : "var(--surface)",
                    outline: i === idx ? "2px solid var(--cobalt-400)" : undefined,
                  }}>
                  {i + 1}
                </button>
              );
            })}
          </div>
          <p className="text-[11.5px] mt-3" style={{ color: "var(--fg-muted)" }}>
            {Object.keys(responses).filter((k) => answered(questions.find((x) => x.id === k)!, responses[k])).length} answered · {review.size} for review
          </p>
          <OAButton variant="gold" size="sm" className="w-full mt-3 justify-center" onClick={submit}><Send /> Submit</OAButton>
        </OACard>
      </div>
    </AppShell>
  );
}
