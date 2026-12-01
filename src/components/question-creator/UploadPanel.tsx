"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileImage, FileText, Loader2, Upload, X, AlertCircle } from "lucide-react";
import { OAButton, OACard } from "@/components/ui";
import { formatOf, type QcPublicSettings } from "@/lib/question-creator/constants";
import { formatBytes, qcApi, uploadWithProgress } from "./api";

const IMAGE = new Set(["jpg", "jpeg", "png", "webp"]);

export function UploadPanel({ settings }: { settings: QcPublicSettings | null }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number[]>([]);
  const [dragging, setDragging] = useState(false);

  const formats = settings?.allowedFormats ?? [];
  const accept = formats.map((f) => `.${f}`).join(",");

  function add(list: FileList | null) {
    if (!list || !settings) return;
    const next = [...files];
    const problems: string[] = [];
    for (const f of Array.from(list)) {
      const fmt = formatOf(f.name);
      if (!fmt || !formats.includes(fmt)) { problems.push(`${f.name}: unsupported file type`); continue; }
      if (f.size > settings.maxFileMb * 1048576) { problems.push(`${f.name}: larger than ${settings.maxFileMb} MB`); continue; }
      if (f.size === 0) { problems.push(`${f.name}: empty file`); continue; }
      if (next.some((x) => x.name === f.name && x.size === f.size)) continue;
      next.push(f);
    }
    if (next.length > settings.maxFiles) problems.push(`You can upload up to ${settings.maxFiles} files.`);
    setFiles(next.slice(0, settings.maxFiles));
    setError(problems.join(" · "));
  }

  async function start() {
    setBusy(true);
    setError("");
    try {
      const { sessionId, uploads } = await qcApi.create(files.map((f) => ({ name: f.name, size: f.size })));
      setProgress(files.map(() => 0));
      await Promise.all(uploads.map((u, i) => uploadWithProgress(u.url, files[i], (p) =>
        setProgress((prev) => prev.map((v, j) => (j === i ? p : v))))));
      router.push(`/question-creator/${sessionId}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (settings && !settings.enabled) {
    return (
      <OACard className="flex items-start gap-3">
        <AlertCircle size={20} style={{ color: "var(--warning-tx)" }} />
        <p className="text-[14px]" style={{ color: "var(--ink-700)" }}>Question Creator is switched off right now. Please check back later.</p>
      </OACard>
    );
  }

  return (
    <OACard style={{ padding: "20px 22px" }}>
      <h2 className="font-bold text-[18px] mb-1" style={{ fontFamily: "var(--font-display)" }}>1. Upload your study material</h2>
      <p className="text-[13px] mb-4" style={{ color: "var(--fg-muted)" }}>
        Photos of textbook pages, notes, PDFs or Word files. Up to {settings?.maxFiles ?? "…"} files, {settings?.maxFileMb ?? "…"} MB each.
      </p>

      <button
        type="button"
        disabled={busy || !settings}
        onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); add(e.dataTransfer.files); }}
        className="w-full flex flex-col items-center justify-center gap-2 rounded-[var(--r-lg)] border-2 border-dashed px-4 py-8 text-center cursor-pointer transition-colors"
        style={{ borderColor: dragging ? "var(--cobalt-400)" : "var(--line-300)", background: dragging ? "var(--cobalt-50)" : "var(--surface)" }}
      >
        <Upload size={28} style={{ color: "var(--brand)" }} />
        <span className="font-semibold text-[15px]" style={{ color: "var(--ink-900)" }}>Tap to choose files, or drop them here</span>
        <span className="text-[12px]" style={{ color: "var(--fg-muted)" }}>{formats.map((f) => f.toUpperCase()).join(" · ")}</span>
      </button>
      <input ref={input} type="file" multiple accept={accept} className="hidden" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />

      {files.length > 0 && (
        <ul className="mt-4 flex flex-col gap-2">
          {files.map((f, i) => {
            const fmt = formatOf(f.name) ?? "";
            const Icon = IMAGE.has(fmt) ? FileImage : FileText;
            return (
              <li key={`${f.name}-${f.size}`} className="flex items-center gap-3 rounded-[var(--r-md)] border px-3 py-2" style={{ borderColor: "var(--line-200)" }}>
                <Icon size={18} style={{ color: "var(--brand)" }} className="shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-semibold truncate" style={{ color: "var(--ink-900)" }}>{f.name}</p>
                  <p className="text-[11.5px]" style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
                    {fmt.toUpperCase()} · {formatBytes(f.size)}{busy && progress[i] !== undefined ? ` · ${progress[i]}%` : ""}
                  </p>
                </div>
                {!busy && (
                  <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}
                    className="p-1.5 rounded-md hover:bg-[var(--line-200)] cursor-pointer">
                    <X size={16} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {error && (
        <p role="alert" className="mt-3 text-[13px] flex items-start gap-1.5" style={{ color: "var(--danger)" }}>
          <AlertCircle size={15} className="shrink-0 mt-0.5" /> {error}
        </p>
      )}

      <OAButton className="w-full mt-4 justify-center" size="lg" disabled={!files.length || busy} onClick={start}>
        {busy ? <><Loader2 className="animate-spin" /> Uploading…</> : <>Upload &amp; read material</>}
      </OAButton>
      <p className="text-[11.5px] mt-2 text-center" style={{ color: "var(--fg-muted)" }}>
        Files are stored privately and deleted as soon as they have been read.
      </p>
    </OACard>
  );
}
