import Link from "next/link";
import type { Metadata } from "next";
import { AlertTriangle, Coins, Cpu, Database, FilePlus2, ListChecks, Users, Wallet } from "lucide-react";
import { requireAdmin } from "@/lib/admin/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { getSettings } from "@/lib/question-creator/settings";
import { CREDIT_UNIT_SIZE } from "@/lib/question-creator/constants";
import { AdminShell } from "@/components/admin/AdminShell";
import { StatCard } from "@/components/admin/StatCard";
import { QcSettingsForm } from "@/components/admin/QcSettingsForm";
import { OACard, OACardHeader, OACardTitle } from "@/components/ui";

export const metadata: Metadata = {
  title: "Question Creator | OlympiadIQ Admin",
  description: "Settings, usage and AI cost of Question Creator.",
};
export const dynamic = "force-dynamic";

interface LogRow {
  kind: string; status: string; delivered: number | null; requested: number | null; credits_charged: number;
  input_tokens: number; output_tokens: number; est_cost_usd: number; user_id: string | null; providers: string[];
  error_message: string | null; created_at: string; session_id: string | null;
}

const compact = (n: number) => new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(n);

function thirtyDaysAgo(): string {
  return new Date(Date.now() - 30 * 86400_000).toISOString();
}

export default async function AdminQuestionCreatorPage() {
  const admin = await requireAdmin();
  const db = createServiceClient();
  const since = thirtyDaysAgo();
  const [settings, logsRes, sessionsRes] = await Promise.all([
    getSettings(true),
    db.from("qc_generation_logs")
      .select("kind,status,delivered,requested,credits_charged,input_tokens,output_tokens,est_cost_usd,user_id,providers,error_message,created_at,session_id")
      .order("created_at", { ascending: false }).limit(10000),
    db.from("qc_sessions").select("user_id", { count: "exact" }).neq("status", "uploading").limit(10000),
  ]);

  if (logsRes.error && /qc_|does not exist|schema cache/i.test(logsRes.error.message)) {
    return (
      <AdminShell adminName={admin.fullName} title="Question Creator" subtitle="Settings, usage and AI cost">
        <OACard className="flex items-start gap-3">
          <Database size={20} style={{ color: "var(--warning-tx)", flexShrink: 0, marginTop: 2 }} />
          <p className="text-[13px]" style={{ color: "var(--ink-700)" }}>
            Run <code>supabase/migrations/027_question_creator.sql</code> in the Supabase SQL editor, then reload this page.
          </p>
        </OACard>
      </AdminShell>
    );
  }

  const logs = (logsRes.data ?? []) as LogRow[];
  const recent = logs.filter((l) => l.created_at >= since);
  const gens = logs.filter((l) => l.kind === "generate");
  const totalQuestions = logs.filter((l) => l.kind !== "analyse").reduce((s, l) => s + (l.delivered ?? 0), 0);
  const students = new Set((sessionsRes.data ?? []).map((r) => (r as { user_id: string }).user_id)).size;
  const failed = logs.filter((l) => l.status !== "success");
  const sum = (rows: LogRow[], k: "input_tokens" | "output_tokens" | "est_cost_usd" | "credits_charged") => rows.reduce((s, l) => s + Number(l[k] ?? 0), 0);
  const providers = new Map<string, number>();
  for (const l of logs) for (const p of l.providers ?? []) providers.set(p, (providers.get(p) ?? 0) + 1);
  const successRate = gens.length ? Math.round((gens.filter((g) => g.status === "success").length / gens.length) * 100) : null;
  const avgTokPerQ = totalQuestions ? Math.round((sum(logs, "input_tokens") + sum(logs, "output_tokens")) / totalQuestions) : null;

  return (
    <AdminShell adminName={admin.fullName} title="Question Creator" subtitle="Settings, usage and AI cost">
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <StatCard label="Question sets" value={String(sessionsRes.count ?? 0)} hint={`${gens.length} generations · ${recent.filter((l) => l.kind === "generate").length} in 30 days`} Icon={FilePlus2} />
          <StatCard label="Students using it" value={String(students)} hint="Uploaded at least once" Icon={Users} />
          <StatCard label="Questions generated" value={compact(totalQuestions)} hint={successRate === null ? "—" : `${successRate}% of sets complete`} Icon={ListChecks} />
          <StatCard label="Failed / partial" value={String(failed.length)} hint="Analyses, generations and regenerations" Icon={AlertTriangle} tone={failed.length ? "warning" : "default"} />
          <StatCard label="AI tokens" value={compact(sum(logs, "input_tokens") + sum(logs, "output_tokens"))} hint={`${compact(sum(logs, "input_tokens"))} in · ${compact(sum(logs, "output_tokens"))} out`} Icon={Cpu} />
          <StatCard label="Tokens per question" value={avgTokPerQ === null ? "—" : compact(avgTokPerQ)} hint="All calls ÷ questions delivered" Icon={Cpu} />
          <StatCard label="Estimated AI cost" value={`$${sum(logs, "est_cost_usd").toFixed(2)}`} hint={`$${sum(recent, "est_cost_usd").toFixed(2)} in 30 days · free tiers count as $0`} Icon={Coins} />
          <StatCard label="Credits charged" value={compact(sum(logs, "credits_charged"))} hint="Complete sets only (partial sets are refunded)" Icon={Wallet} />
        </div>

        <OACard>
          <OACardHeader><OACardTitle>Settings</OACardTitle></OACardHeader>
          <QcSettingsForm initial={settings} />
          <p className="text-[12.5px] mt-4" style={{ color: "var(--fg-muted)" }}>
            Credit price: {settings.creditsPerUnit ? `${settings.creditsPerUnit} credits per ${CREDIT_UNIT_SIZE} questions` : "free (not priced or charging off)"} ·{" "}
            set it under <Link href="/admin/credits/pricing" className="underline">Credits → Pricing</Link> (feature “Question Creator (per 10 questions)”).
          </p>
        </OACard>

        <div className="grid lg:grid-cols-3 gap-4">
          <OACard className="lg:col-span-2">
            <OACardHeader><OACardTitle>Recent failures</OACardTitle></OACardHeader>
            {failed.length === 0 ? <p className="text-[13px]" style={{ color: "var(--fg-muted)" }}>None.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-[12.5px]">
                  <thead><tr className="text-left" style={{ color: "var(--fg-muted)" }}><th className="py-1 pr-2">When</th><th className="pr-2">Step</th><th className="pr-2">Result</th><th className="pr-2">Qs</th><th>Error</th></tr></thead>
                  <tbody>
                    {failed.slice(0, 25).map((l, i) => (
                      <tr key={i} className="border-t" style={{ borderColor: "var(--line-200)" }}>
                        <td className="py-1.5 pr-2 whitespace-nowrap">{new Date(l.created_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}</td>
                        <td className="pr-2">{l.kind}</td>
                        <td className="pr-2">{l.status}</td>
                        <td className="pr-2 font-mono">{l.requested ? `${l.delivered ?? 0}/${l.requested}` : "—"}</td>
                        <td className="max-w-[320px] truncate" title={l.error_message ?? ""}>{l.error_message ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </OACard>
          <OACard>
            <OACardHeader><OACardTitle>AI providers used</OACardTitle></OACardHeader>
            {providers.size === 0 ? <p className="text-[13px]" style={{ color: "var(--fg-muted)" }}>No calls yet.</p> : (
              <ul className="flex flex-col gap-1.5 text-[13px]">
                {[...providers.entries()].sort((a, b) => b[1] - a[1]).map(([p, n]) => (
                  <li key={p} className="flex justify-between gap-2"><span className="font-mono truncate">{p}</span><span>{n}</span></li>
                ))}
              </ul>
            )}
          </OACard>
        </div>
      </div>
    </AdminShell>
  );
}
