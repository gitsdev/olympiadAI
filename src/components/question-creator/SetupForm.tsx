"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ChevronDown, Coins, Loader2, ScanSearch, Sparkles, Wand2 } from "lucide-react";
import { OAButton, OACard } from "@/components/ui";
import {
  BOARDS, DIFFICULTIES, DIFFICULTY_LABELS, PRESET_COUNTS, TYPE_LABELS, creditCost, totalOf,
  type GenerationConfig, type QcBoard, type QcDifficulty, type QcPublicSettings, type QcQuestion, type QcSession, type QuestionType,
} from "@/lib/question-creator/constants";
import { QcApiError, qcApi } from "./api";

type Mode = QcDifficulty | "mixed";

const DIFF_HELP: Record<Mode, string> = {
  easy: "Basic knowledge, definitions, direct concepts",
  medium: "Understanding, application, comparison, multi-step",
  hard: "Analytical, higher-order, Olympiad-level",
  mixed: "Choose how many of each",
};

function split(total: number): Record<QcDifficulty, number> {
  const e = Math.round(total / 3), m = Math.round(total / 3);
  return { easy: e, medium: m, hard: total - e - m };
}

export function SetupForm({ session, settings, isAdmin, onGenerating, onDone }: {
  session: QcSession;
  settings: QcPublicSettings;
  isAdmin: boolean;
  onGenerating: () => void;
  onDone: (s: QcSession, q: QcQuestion[], error?: string) => void;
}) {
  const router = useRouter();
  const prev = session.config;
  const prevTotal = prev.counts ? totalOf(prev.counts) : 0;
  const clamp = (n: number) => Math.min(settings.maxQuestions, Math.max(settings.minQuestions, n));

  // Detected details (editable)
  const [subject, setSubject] = useState(session.subject ?? "");
  const [classLevel, setClassLevel] = useState<number | null>(session.class_level);
  const [board, setBoard] = useState<QcBoard | null>(session.board);
  const [topic, setTopic] = useState(session.topic ?? "");

  // Generation settings
  const [total, setTotal] = useState(clamp(prevTotal || 10));
  const [custom, setCustom] = useState(prevTotal > 0 && !(PRESET_COUNTS as readonly number[]).includes(prevTotal));
  const [mode, setMode] = useState<Mode>(() => {
    if (!prev.counts) return "mixed";
    const nz = DIFFICULTIES.filter((d) => prev.counts![d] > 0);
    return nz.length === 1 ? nz[0] : "mixed";
  });
  const [mix, setMix] = useState<Record<QcDifficulty, number>>(prev.counts ?? split(10));
  const allowedTypes = settings.allowedTypes.filter((t) => t !== "diagram" || session.has_diagrams);
  const [auto, setAuto] = useState(prev.types === undefined || prev.types === "auto");
  const [types, setTypes] = useState<QuestionType[]>(Array.isArray(prev.types) ? prev.types.filter((t) => allowedTypes.includes(t)) : ["mcq"]);
  const [answers, setAnswers] = useState(prev.includeAnswers ?? true);
  const [explanations, setExplanations] = useState(prev.includeExplanations ?? true);
  const [marks, setMarks] = useState(prev.includeMarks ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; buy?: boolean } | null>(null);
  const requestId = useRef<string | null>(null);

  const counts = useMemo<Record<QcDifficulty, number>>(
    () => (mode === "mixed" ? mix : { easy: 0, medium: 0, hard: 0, [mode]: total }),
    [mode, mix, total],
  );
  const sum = totalOf(counts);
  const mismatch = mode === "mixed" && sum !== total;
  const cost = isAdmin ? 0 : creditCost(total, settings.creditsPerUnit);
  const invalid = mismatch || (!auto && types.length === 0) || total < settings.minQuestions || total > settings.maxQuestions;

  function setTotalAndSplit(n: number) {
    const t = clamp(n);
    setTotal(t);
    setMix(split(t));
  }

  async function generate() {
    if (invalid) return;
    setBusy(true);
    setError(null);
    onGenerating();
    // One id per click: a network retry of this click can never be charged twice.
    requestId.current = crypto.randomUUID();
    const config: GenerationConfig = {
      counts, types: auto ? "auto" : types,
      includeAnswers: answers, includeExplanations: explanations, includeMarks: marks,
    };
    try {
      const r = await qcApi.generate(session.id, {
        ...config, requestId: requestId.current,
        subject: subject.trim() || null, classLevel, board, topic: topic.trim() || null,
      });
      router.refresh(); // update the credit balance in the top bar
      onDone(r.session, r.questions);
    } catch (e) {
      const err = e as QcApiError;
      const buy = err.body?.code === "INSUFFICIENT_CREDITS";
      setError({ message: err.message, buy });
      setBusy(false);
      router.refresh();
      onDone(session, [], err.message);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Content analysis */}
      <OACard style={{ padding: "18px 20px" }}>
        <div className="flex items-center gap-2 mb-2">
          <ScanSearch size={18} style={{ color: "var(--brand)" }} />
          <h2 className="font-bold text-[17px]" style={{ fontFamily: "var(--font-display)" }}>Content Analysis</h2>
        </div>
        {session.summary && <p className="text-[14px] mb-3" style={{ color: "var(--ink-700)" }}>{session.summary}</p>}
        {session.status_message && session.status !== "failed" && (
          <p className="text-[12.5px] mb-3 flex items-start gap-1.5" style={{ color: "var(--warning-tx)" }}><AlertCircle size={14} className="shrink-0 mt-0.5" /> {session.status_message}</p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="qc-label" htmlFor="qc-subject">Subject</label>
            <input id="qc-subject" className="qc-input" value={subject} maxLength={60} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Science" />
          </div>
          <div>
            <label className="qc-label" htmlFor="qc-class">Class</label>
            <select id="qc-class" className="qc-input" value={classLevel ?? ""} onChange={(e) => setClassLevel(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Not sure</option>
              {settings.allowedClasses.map((c) => <option key={c} value={c}>Class {c}</option>)}
            </select>
          </div>
          <div>
            <label className="qc-label" htmlFor="qc-board">Board</label>
            <select id="qc-board" className="qc-input" value={board ?? ""} onChange={(e) => setBoard((e.target.value || null) as QcBoard | null)}>
              <option value="">Not sure</option>
              {BOARDS.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </div>
          <div>
            <label className="qc-label" htmlFor="qc-topic">Topic</label>
            <input id="qc-topic" className="qc-input" value={topic} maxLength={120} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Human Body" />
          </div>
        </div>
        {session.subtopics.length > 0 && (
          <div className="mt-3">
            <p className="qc-label">Identified subtopics</p>
            <div className="flex flex-wrap gap-1.5">
              {session.subtopics.map((s) => (
                <span key={s.name} className="text-[12.5px] px-2.5 py-1 rounded-full" style={{ background: "var(--cobalt-50)", color: "var(--ink-900)" }}>{s.name}</span>
              ))}
            </div>
          </div>
        )}
        <p className="text-[12px] mt-3" style={{ color: "var(--fg-muted)" }}>Not the right material? Go back and upload it again.</p>
      </OACard>

      {/* Settings */}
      <OACard style={{ padding: "18px 20px" }}>
        <div className="flex items-center gap-2 mb-3">
          <Sparkles size={18} style={{ color: "var(--brand)" }} />
          <h2 className="font-bold text-[17px]" style={{ fontFamily: "var(--font-display)" }}>Question settings</h2>
        </div>

        <p className="qc-label">How many questions?</p>
        <div className="flex flex-wrap gap-2 items-center">
          {PRESET_COUNTS.filter((n) => n >= settings.minQuestions && n <= settings.maxQuestions).map((n) => (
            <button key={n} className="qc-chip" aria-pressed={!custom && total === n} onClick={() => { setCustom(false); setTotalAndSplit(n); }}>{n}</button>
          ))}
          <button className="qc-chip" aria-pressed={custom} onClick={() => setCustom(true)}>Custom</button>
          {custom && (
            <input type="number" aria-label="Custom number of questions" className="qc-input" style={{ width: 90 }}
              min={settings.minQuestions} max={settings.maxQuestions} value={total}
              onChange={(e) => setTotalAndSplit(Math.floor(Number(e.target.value) || settings.minQuestions))} />
          )}
          <span className="ml-auto font-bold text-[20px]" style={{ fontFamily: "var(--font-mono)", color: "var(--ink-900)" }}>{total} <span className="text-[12px] font-normal" style={{ color: "var(--fg-muted)" }}>questions</span></span>
        </div>

        <p className="qc-label mt-5">Difficulty</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(["easy", "medium", "hard", "mixed"] as Mode[]).map((m) => (
            <button key={m} className="qc-chip flex-col !items-start text-left !py-2" aria-pressed={mode === m} onClick={() => setMode(m)}>
              <span className="text-[13.5px]">{m === "mixed" ? "Mixed" : DIFFICULTY_LABELS[m]}</span>
              <span className="text-[11px] font-normal" style={{ color: "var(--fg-muted)" }}>{DIFF_HELP[m]}</span>
            </button>
          ))}
        </div>
        {mode === "mixed" && (
          <div className="grid grid-cols-3 gap-2 mt-3 max-w-[420px]">
            {DIFFICULTIES.map((d) => (
              <div key={d}>
                <label className="qc-label" htmlFor={`mix-${d}`}>{DIFFICULTY_LABELS[d]}</label>
                <input id={`mix-${d}`} type="number" min={0} max={settings.maxQuestions} className="qc-input" value={mix[d]}
                  onChange={(e) => setMix({ ...mix, [d]: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
              </div>
            ))}
            <p className="col-span-3 text-[12.5px]" style={{ color: mismatch ? "var(--danger)" : "var(--fg-muted)" }}>
              Total: {sum}{mismatch ? ` — must add up to ${total}` : ""}
            </p>
          </div>
        )}

        <p className="qc-label mt-5">Question types</p>
        <div className="flex flex-wrap gap-2">
          <button className="qc-chip" aria-pressed={auto} onClick={() => setAuto(true)}><Wand2 size={13} /> Automatic (AI picks)</button>
          <button className="qc-chip" aria-pressed={!auto && types.length === allowedTypes.length} onClick={() => { setAuto(false); setTypes(allowedTypes); }}>Select all</button>
        </div>
        <div className="flex flex-wrap gap-1.5 mt-2">
          {allowedTypes.map((t) => {
            const on = !auto && types.includes(t);
            return (
              <button key={t} className="qc-chip" aria-pressed={on}
                onClick={() => { setAuto(false); setTypes(on ? types.filter((x) => x !== t) : [...(auto ? [] : types), t]); }}>
                {TYPE_LABELS[t]}
              </button>
            );
          })}
        </div>
        {!auto && types.length === 0 && <p className="text-[12.5px] mt-1.5" style={{ color: "var(--danger)" }}>Pick at least one type, or choose Automatic.</p>}

        <details className="mt-5 group">
          <summary className="cursor-pointer text-[13.5px] font-semibold flex items-center gap-1" style={{ color: "var(--ink-700)" }}>
            <ChevronDown size={15} className="transition-transform group-open:rotate-180" /> More options
          </summary>
          <div className="flex flex-col gap-2 mt-3 text-[14px]">
            {([["Show answer key", answers, setAnswers], ["Include explanations", explanations, setExplanations], ["Include marks", marks, setMarks]] as const).map(([label, value, set]) => (
              <label key={label} className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" className="size-4" checked={value} onChange={(e) => set(e.target.checked)} /> {label}
              </label>
            ))}
            <p className="text-[12px]" style={{ color: "var(--fg-muted)" }}>Language: English</p>
          </div>
        </details>

        <div className="mt-5 flex flex-col sm:flex-row sm:items-center gap-3">
          <OAButton size="lg" className="justify-center" onClick={generate} disabled={busy || invalid}>
            {busy ? <><Loader2 className="animate-spin" /> Creating…</> : <><Sparkles /> Generate {total} questions</>}
          </OAButton>
          <span className="text-[13px] flex items-center gap-1.5" style={{ color: "var(--ink-700)" }}>
            <Coins size={15} style={{ color: "var(--gold-500)" }} />
            {cost ? <>This will use <b>{cost} credits</b></> : "Free right now"}
          </span>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-[13px] flex flex-wrap items-center gap-2" style={{ color: "var(--danger)" }}>
            <AlertCircle size={15} /> {error.message}
            {error.buy && <Link href="/credits" className="qc-chip">Buy credits</Link>}
          </p>
        )}
      </OACard>
    </div>
  );
}
