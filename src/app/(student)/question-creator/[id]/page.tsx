"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle, ArrowLeft, Bookmark, BookmarkCheck, Copy, FileSearch, Loader2, Play, Settings2, Sparkles,
} from "lucide-react";
import { AppShell } from "@/components/layout";
import { OAButton, OACard } from "@/components/ui";
import { SetupForm } from "@/components/question-creator/SetupForm";
import { QuestionCard } from "@/components/question-creator/QuestionCard";
import { qcApi } from "@/components/question-creator/api";
import {
  DIFFICULTIES, DIFFICULTY_LABELS, type QcPublicSettings, type QcQuestion, type QcSession,
} from "@/lib/question-creator/constants";

const READ_STEPS = ["Checking your files", "Reading text and images", "Finding topics and key ideas"];
const GEN_STEPS = ["Planning questions across subtopics", "Writing questions", "Checking answers and removing repeats"];

function Progress({ title, steps, note }: { title: string; steps: string[]; note: string }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => Math.min(steps.length - 1, x + 1)), 9000);
    return () => clearInterval(t);
  }, [steps.length]);
  return (
    <OACard style={{ padding: "28px 24px" }} className="flex flex-col items-center text-center gap-3" aria-live="polite">
      <Loader2 size={34} className="animate-spin" style={{ color: "var(--brand)" }} />
      <h2 className="font-bold text-[18px]" style={{ fontFamily: "var(--font-display)" }}>{title}</h2>
      <ol className="flex flex-col gap-1.5 text-[13.5px] text-left">
        {steps.map((s, k) => (
          <li key={s} style={{ color: k <= i ? "var(--ink-900)" : "var(--fg-muted)", fontWeight: k === i ? 600 : 400 }}>
            {k < i ? "✓" : k === i ? "•" : "○"} {s}
          </li>
        ))}
      </ol>
      <p className="text-[12.5px]" style={{ color: "var(--fg-muted)" }}>{note}</p>
    </OACard>
  );
}

export default function QuestionCreatorSessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [session, setSession] = useState<QcSession | null>(null);
  const [questions, setQuestions] = useState<QcQuestion[]>([]);
  const [settings, setSettings] = useState<QcPublicSettings | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [editSettings, setEditSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  /** True while THIS page is waiting on the analyse call (render-safe mirror of `started`). */
  const [reading, setReading] = useState(false);
  const started = useRef(false);

  const load = useCallback(async () => {
    const r = await qcApi.get(id);
    setSession(r.session);
    setQuestions(r.questions);
    return r.session;
  }, [id]);

  const analyse = useCallback((s: QcSession) => {
    started.current = true;
    setReading(true);
    setError("");
    setSession({ ...s, status: "analysing" });
    qcApi.analyse(id)
      .then((r) => setSession(r.session))
      .catch((e) => { setError((e as Error).message); load().catch(() => undefined); })
      .finally(() => setReading(false));
  }, [id, load]);

  useEffect(() => {
    qcApi.settings().then((r) => { setSettings(r.settings); setIsAdmin(r.isAdmin); }).catch(() => undefined);
    qcApi.get(id).then((r) => {
      setSession(r.session);
      setQuestions(r.questions);
      // Fresh upload: read it now (once, even under StrictMode double effects).
      if (r.session.status === "uploading" && !started.current) analyse(r.session);
    }).catch((e) => setError((e as Error).message));
  }, [id, analyse]);

  // Reloaded while the server was busy: poll until it finishes.
  useEffect(() => {
    if (!session || generating || reading) return;
    if (session.status !== "generating" && session.status !== "analysing") return;
    const t = setInterval(() => load().catch(() => undefined), 5000);
    return () => clearInterval(t);
  }, [session, generating, reading, load]);

  async function toggleSave() {
    if (!session) return;
    setBusy(true);
    try {
      const r = await qcApi.update(session.id, { saved: !session.saved });
      setSession(r.session);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function another() {
    setBusy(true);
    try {
      const { sessionId } = await qcApi.clone(id);
      router.push(`/question-creator/${sessionId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const s = session;
  const hasSet = s && (s.status === "generated" || s.status === "partial") && questions.length > 0;
  const showSetup = s && settings && (s.status === "ready" || s.status === "failed" || (hasSet && editSettings) || ((s.status === "generated" || s.status === "partial") && !questions.length));

  return (
    <AppShell title={s?.title ?? "Question Creator"} subtitle="Upload. Generate. Practice.">
      <div className="max-w-[920px] mx-auto px-4 sm:px-7 py-6 pb-12 flex flex-col gap-5">
        <Link href="/question-creator" className="text-[13px] inline-flex items-center gap-1 self-start" style={{ color: "var(--ink-700)" }}>
          <ArrowLeft size={14} /> Question Creator
        </Link>

        {error && (
          <p role="alert" className="text-[13.5px] flex items-start gap-1.5" style={{ color: "var(--danger)" }}>
            <AlertCircle size={16} className="shrink-0 mt-0.5" /> {error}
          </p>
        )}

        {!s && !error && <Loader2 className="animate-spin" style={{ color: "var(--fg-muted)" }} />}

        {s?.status === "analysing" && (
          <Progress title="Reading your material…" steps={READ_STEPS} note="This usually takes under a minute. Please keep this page open." />
        )}

        {s?.status === "uploading" && !reading && (
          <OACard className="flex flex-col gap-3">
            <p className="text-[14px]">{s.status_message ?? "Your files are uploaded but haven't been read yet."}</p>
            <OAButton className="self-start" onClick={() => analyse(s)}>
              <FileSearch /> Try reading again
            </OAButton>
          </OACard>
        )}

        {s?.status === "unreadable" && (
          <OACard className="flex flex-col gap-3">
            <p className="font-semibold text-[15px] flex items-center gap-2" style={{ color: "var(--danger)" }}><AlertCircle size={18} /> We couldn&apos;t use this material</p>
            <p className="text-[14px]" style={{ color: "var(--ink-700)" }}>{s.status_message}</p>
            <p className="text-[13px]" style={{ color: "var(--fg-muted)" }}>No questions were created and no credits were used.</p>
            <Link href="/question-creator"><OAButton>Upload different files</OAButton></Link>
          </OACard>
        )}

        {(generating || s?.status === "generating") && (
          <Progress title="Creating your questions…" steps={GEN_STEPS} note="Bigger sets take up to 2–3 minutes. Please keep this page open." />
        )}

        {showSetup && (
          <div hidden={generating}>
            {s.status === "failed" && s.status_message && (
              <p role="alert" className="mb-3 text-[13.5px] flex items-start gap-1.5" style={{ color: "var(--danger)" }}><AlertCircle size={16} className="shrink-0 mt-0.5" /> {s.status_message}</p>
            )}
            <SetupForm
              session={s} settings={settings} isAdmin={isAdmin}
              onGenerating={() => { setGenerating(true); setError(""); }}
              onDone={(ns, qs, err) => {
                setGenerating(false);
                if (!err) { setSession(ns); setQuestions(qs); setEditSettings(false); }
                else load().catch(() => undefined);
              }}
            />
          </div>
        )}

        {hasSet && !editSettings && !generating && (
          <>
            <OACard style={{ padding: "16px 18px" }}>
              {s.status_message && (
                <p className="text-[13.5px] mb-2 flex items-start gap-1.5" style={{ color: s.status === "partial" ? "var(--warning-tx)" : "var(--ink-700)" }}>
                  <AlertCircle size={15} className="shrink-0 mt-0.5" /> {s.status_message}
                </p>
              )}
              {s.status === "generated" && <p className="text-[14px] mb-2 font-semibold" style={{ color: "var(--success-tx)" }}>🎉 Your {questions.length} questions are ready!</p>}
              <p className="text-[12.5px] mb-3" style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
                {[s.subject, s.class_level ? `Class ${s.class_level}` : null, s.board, s.topic].filter(Boolean).join(" · ")} ·{" "}
                {DIFFICULTIES.map((d) => `${DIFFICULTY_LABELS[d]} ${questions.filter((q) => q.difficulty === d).length}`).join(" / ")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Link href={`/question-creator/${id}/practice`}><OAButton><Play /> Start practice</OAButton></Link>
                <OAButton variant="soft" onClick={toggleSave} disabled={busy}>
                  {s.saved ? <><BookmarkCheck /> Saved</> : <><Bookmark /> Save question set</>}
                </OAButton>
                <OAButton variant="ghost" onClick={another} disabled={busy}><Copy /> Generate another set</OAButton>
                <OAButton variant="ghost" onClick={() => setEditSettings(true)}><Settings2 /> Change settings</OAButton>
              </div>
            </OACard>
            <div className="flex flex-col gap-3">
              {questions.map((q) => (
                <QuestionCard key={q.id} q={q}
                  showAnswers={s.config.includeAnswers !== false}
                  showExplanations={false}
                  onChange={(n) => setQuestions((qs) => qs.map((x) => (x.id === n.id ? n : x)))}
                  onDelete={(qid) => setQuestions((qs) => qs.filter((x) => x.id !== qid).map((x, i) => ({ ...x, question_number: i + 1 })))}
                />
              ))}
            </div>
          </>
        )}

        {hasSet && editSettings && !generating && (
          <p className="text-[12.5px] -mt-2 flex items-center gap-1.5" style={{ color: "var(--warning-tx)" }}>
            <Sparkles size={14} /> Generating again replaces the current {questions.length} questions.
            <button className="qc-chip" onClick={() => setEditSettings(false)}>Keep current set</button>
          </p>
        )}
      </div>
    </AppShell>
  );
}
