"use client";

import { useEffect, useState } from "react";
import { BookOpenCheck, ListChecks, ShieldCheck, Sparkles } from "lucide-react";
import { AppShell } from "@/components/layout";
import { OACard } from "@/components/ui";
import { UploadPanel } from "@/components/question-creator/UploadPanel";
import { MySets } from "@/components/question-creator/MySets";
import { qcApi } from "@/components/question-creator/api";
import { CREDIT_UNIT_SIZE, type QcPublicSettings } from "@/lib/question-creator/constants";

const STEPS = [
  { Icon: BookOpenCheck, title: "Upload", text: "Photos, PDFs or Word files of any chapter" },
  { Icon: Sparkles, title: "Generate", text: "Pick how many, how hard and which question types" },
  { Icon: ListChecks, title: "Practise", text: "Answer, check, review and retake" },
];

export default function QuestionCreatorPage() {
  const [settings, setSettings] = useState<QcPublicSettings | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    qcApi.settings().then((r) => setSettings(r.settings)).catch((e) => setError((e as Error).message));
  }, []);

  return (
    <AppShell title="Question Creator" subtitle="Upload. Generate. Practice.">
      <div className="max-w-[1100px] mx-auto px-4 sm:px-7 py-6 pb-12 flex flex-col gap-5">
        <OACard style={{ padding: "20px 22px", background: "linear-gradient(135deg, var(--cobalt-50), var(--surface))" }}>
          <p className="text-[12px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--brand)" }}>Question Creator by OlympiadIQ</p>
          <h1 className="font-bold mt-1" style={{ fontFamily: "var(--font-display)", fontSize: "clamp(20px, 3vw, 26px)", letterSpacing: "-0.02em" }}>
            Turn your study material into practice questions
          </h1>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
            {STEPS.map(({ Icon, title, text }, i) => (
              <div key={title} className="flex items-start gap-2.5">
                <span className="flex items-center justify-center rounded-full shrink-0 size-9" style={{ background: "var(--surface)", border: "1px solid var(--line-200)" }}>
                  <Icon size={18} style={{ color: "var(--brand)" }} />
                </span>
                <div>
                  <p className="font-semibold text-[14px]" style={{ color: "var(--ink-900)" }}>{i + 1}. {title}</p>
                  <p className="text-[12.5px]" style={{ color: "var(--ink-700)" }}>{text}</p>
                </div>
              </div>
            ))}
          </div>
          {settings?.creditsPerUnit ? (
            <p className="text-[12.5px] mt-3" style={{ color: "var(--ink-700)" }}>
              Cost: {settings.creditsPerUnit} credits per {CREDIT_UNIT_SIZE} questions. You only pay when the full set is created.
            </p>
          ) : null}
        </OACard>

        {error && <p role="alert" className="text-[13px]" style={{ color: "var(--danger)" }}>{error}</p>}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-5 items-start">
          <div className="flex flex-col gap-3">
            <UploadPanel settings={settings} />
            <p className="flex items-start gap-2 text-[12px] px-1" style={{ color: "var(--fg-muted)" }}>
              <ShieldCheck size={15} className="shrink-0 mt-0.5" style={{ color: "var(--brand)" }} />
              Questions are made only from your material. Always check answers with your textbook or teacher.
            </p>
          </div>
          <MySets />
        </div>
      </div>
    </AppShell>
  );
}
