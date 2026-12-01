"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { OAButton } from "@/components/ui";
import { FILE_FORMATS, QUESTION_TYPES, TYPE_LABELS, type QcPublicSettings } from "@/lib/question-creator/constants";
import { saveQuestionCreatorSettings, type QcSettingsInput } from "@/actions/admin/question-creator";

const CLASSES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

export function QcSettingsForm({ initial }: { initial: QcPublicSettings }) {
  const [v, setV] = useState<QcSettingsInput>({
    enabled: initial.enabled,
    min_questions: initial.minQuestions,
    max_questions: initial.maxQuestions,
    max_file_mb: initial.maxFileMb,
    max_files: initial.maxFiles,
    allowed_formats: initial.allowedFormats,
    allowed_classes: initial.allowedClasses,
    allowed_types: initial.allowedTypes,
    daily_sets_limit: initial.dailySetsLimit,
    daily_regen_limit: initial.dailyRegenLimit,
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const num = (key: keyof QcSettingsInput, label: string, min: number, max: number) => (
    <label className="flex flex-col gap-1 text-[13px]">
      <span style={{ color: "var(--ink-700)" }}>{label}</span>
      <input type="number" min={min} max={max} value={v[key] as number}
        onChange={(e) => setV({ ...v, [key]: Math.floor(Number(e.target.value) || 0) })}
        className="h-9 rounded-md border px-2" style={{ borderColor: "var(--line-300)" }} />
    </label>
  );
  const chips = <T extends string | number>(all: readonly T[], selected: T[], key: keyof QcSettingsInput, label: (x: T) => string) => (
    <div className="flex flex-wrap gap-1.5">
      {all.map((x) => {
        const on = selected.includes(x);
        return (
          <button key={String(x)} type="button" aria-pressed={on} onClick={() => setV({ ...v, [key]: toggle(selected, x) })}
            className="px-2.5 py-1 rounded-md border text-[12.5px] cursor-pointer"
            style={{ borderColor: on ? "var(--cobalt-400)" : "var(--line-300)", background: on ? "var(--cobalt-50)" : "var(--surface)" }}>
            {label(x)}
          </button>
        );
      })}
    </div>
  );

  function save() {
    setMsg(null);
    start(async () => {
      const r = await saveQuestionCreatorSettings(v);
      setMsg(r.error ? { ok: false, text: r.error } : { ok: true, text: "Saved." });
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <label className="flex items-center gap-2 text-[14px] font-semibold cursor-pointer">
        <input type="checkbox" className="size-4" checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} />
        Question Creator enabled for students
      </label>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {num("min_questions", "Min questions", 1, 100)}
        {num("max_questions", "Max questions", 1, 100)}
        {num("max_file_mb", "Max file size (MB, ≤15)", 1, 15)}
        {num("max_files", "Max files per upload", 1, 10)}
        {num("daily_sets_limit", "Sets per student / day", 1, 200)}
        {num("daily_regen_limit", "Regenerations / day", 0, 500)}
      </div>
      <div><p className="text-[13px] mb-1.5" style={{ color: "var(--ink-700)" }}>Supported file formats</p>{chips(FILE_FORMATS, v.allowed_formats, "allowed_formats", (x) => x.toUpperCase())}</div>
      <div><p className="text-[13px] mb-1.5" style={{ color: "var(--ink-700)" }}>Allowed classes</p>{chips(CLASSES, v.allowed_classes, "allowed_classes", (x) => `Class ${x}`)}</div>
      <div><p className="text-[13px] mb-1.5" style={{ color: "var(--ink-700)" }}>Question types</p>{chips(QUESTION_TYPES, v.allowed_types, "allowed_types", (x) => TYPE_LABELS[x])}</div>
      <div className="flex items-center gap-3">
        <OAButton size="sm" onClick={save} disabled={pending}>{pending && <Loader2 className="animate-spin" />} Save settings</OAButton>
        {msg && <span className="text-[13px]" style={{ color: msg.ok ? "var(--success-tx)" : "var(--danger)" }}>{msg.text}</span>}
      </div>
    </div>
  );
}
