"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Copy, FolderOpen, Library, Loader2, Play, Trash2 } from "lucide-react";
import { OABadge, OACard } from "@/components/ui";
import { qcApi, type SessionListItem } from "./api";

const STATUS: Record<string, { label: string; tone: "green" | "amber" | "red" | "neutral" | "cobalt" }> = {
  generated: { label: "Ready", tone: "green" },
  partial: { label: "Partial", tone: "amber" },
  ready: { label: "Not generated", tone: "cobalt" },
  analysing: { label: "Reading…", tone: "neutral" },
  generating: { label: "Creating…", tone: "neutral" },
  failed: { label: "Failed", tone: "red" },
  unreadable: { label: "Unreadable", tone: "red" },
};

export function MySets() {
  const router = useRouter();
  const [sets, setSets] = useState<SessionListItem[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    qcApi.list().then((r) => setSets(r.sessions)).catch((e) => setError((e as Error).message));
  }, []);

  async function remove(id: string) {
    if (!confirm("Delete this question set? This can't be undone.")) return;
    setBusy(id);
    try {
      await qcApi.remove(id);
      setSets((s) => s?.filter((x) => x.id !== id) ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function another(id: string) {
    setBusy(id);
    try {
      const { sessionId } = await qcApi.clone(id);
      router.push(`/question-creator/${sessionId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  return (
    <OACard style={{ padding: "18px 20px" }}>
      <div className="flex items-center gap-2 mb-3">
        <Library size={18} style={{ color: "var(--brand)" }} />
        <h2 className="font-bold text-[17px]" style={{ fontFamily: "var(--font-display)" }}>My Question Sets</h2>
      </div>
      {error && <p role="alert" className="text-[13px] mb-2" style={{ color: "var(--danger)" }}>{error}</p>}
      {sets === null && !error && <Loader2 className="animate-spin" size={18} style={{ color: "var(--fg-muted)" }} />}
      {sets?.length === 0 && (
        <p className="text-[13px]" style={{ color: "var(--fg-muted)" }}>Your question sets will appear here.</p>
      )}
      <ul className="flex flex-col gap-2.5">
        {sets?.map((s) => {
          const st = STATUS[s.status] ?? { label: s.status, tone: "neutral" as const };
          const c = s.config?.counts;
          const playable = (s.status === "generated" || s.status === "partial") && s.total_questions > 0;
          return (
            <li key={s.id} className="rounded-[var(--r-md)] border p-3" style={{ borderColor: "var(--line-200)" }}>
              <div className="flex items-start gap-2">
                <Link href={`/question-creator/${s.id}`} className="min-w-0 flex-1">
                  <p className="font-semibold text-[14px] truncate" style={{ color: "var(--ink-900)" }}>{s.title}</p>
                  <p className="text-[12px] truncate" style={{ color: "var(--fg-muted)" }}>
                    {[s.subject, s.class_level ? `Class ${s.class_level}` : null, s.topic].filter(Boolean).join(" · ") || "—"}
                  </p>
                </Link>
                <OABadge tone={st.tone}>{st.label}</OABadge>
              </div>
              <p className="text-[11.5px] mt-1.5" style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
                {s.total_questions} Qs{c ? ` · E${c.easy} M${c.medium} H${c.hard}` : ""} · {new Date(s.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
              </p>
              <div className="flex flex-wrap gap-1.5 mt-2">
                <Link href={`/question-creator/${s.id}`} className="qc-chip"><FolderOpen size={13} /> Open</Link>
                {playable && <Link href={`/question-creator/${s.id}/practice`} className="qc-chip"><Play size={13} /> Practise</Link>}
                {s.status !== "unreadable" && s.status !== "analysing" && (
                  <button className="qc-chip" disabled={busy === s.id} onClick={() => another(s.id)}><Copy size={13} /> New set</button>
                )}
                <button className="qc-chip qc-chip-danger" disabled={busy === s.id} onClick={() => remove(s.id)} aria-label={`Delete ${s.title}`}>
                  <Trash2 size={13} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </OACard>
  );
}
