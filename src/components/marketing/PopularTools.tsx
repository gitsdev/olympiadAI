import Link from "next/link";
import {
  Sparkles, MessageSquareText, ClipboardCheck, ListChecks, FileSearch, FilePlus2,
  Gamepad2, Swords, Timer, Flame, ScanLine, CircleCheck, Download, Zap, Info,
  Play, ArrowRight, Wand2, BrainCircuit, Upload,
} from "lucide-react";

/* ── Popular tools (homepage) ─────────────────────────────────────────────
   Seven product cards, each with a small illustrative UI mock on top.
   Signed-out visitors clicking a CTA are sent to /login by the auth proxy. */

type Tone = { tint: string; accent: string; soft: string };

const TONES = {
  cobalt: { tint: "oklch(0.95 0.035 262)", accent: "var(--brand)", soft: "var(--cobalt-50)" },
  violet: { tint: "oklch(0.95 0.035 290)", accent: "oklch(0.5 0.2 290)", soft: "oklch(0.96 0.025 290)" },
  green:  { tint: "oklch(0.96 0.04 165)",  accent: "oklch(0.52 0.13 160)", soft: "oklch(0.96 0.03 165)" },
  gold:   { tint: "var(--gold-50)",        accent: "var(--gold-700)", soft: "var(--gold-50)" },
  rose:   { tint: "oklch(0.95 0.035 15)",  accent: "oklch(0.56 0.2 20)", soft: "oklch(0.96 0.025 15)" },
} satisfies Record<string, Tone>;

type CtaStyle = "solid" | "soft" | "gold";

type Tool = {
  id?: string;
  tag: string;
  tone: Tone;
  chip?: { Icon: React.ElementType; text: string };
  Icon: React.ElementType;
  title: string;
  desc: string;
  cta: { label: string; href: string; Icon: React.ElementType; style: CtaStyle };
  info?: string;
  Mock: () => React.ReactElement;
  wide?: boolean;
};

/* ── Mocks ─────────────────────────────────────────────────────────────── */
function MockPanel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`rounded-[var(--r-md)] border border-[var(--line-200)] px-3 py-2.5 ${className}`}
      style={{ background: "var(--surface)", boxShadow: "var(--shadow-xs)" }}
    >
      {children}
    </div>
  );
}

function TutorMock() {
  return (
    <div className="flex flex-col gap-2">
      <MockPanel className="self-start max-w-[85%]">
        <p className="text-[12px]" style={{ color: "var(--ink-700)" }}>
          <b style={{ color: "var(--brand)" }}>Q:</b> Convert 3/4 to a decimal &amp; explain?
        </p>
      </MockPanel>
      <div
        className="self-end inline-flex items-center gap-1.5 rounded-[var(--r-md)] px-3 py-2 text-[12px] font-semibold text-white"
        style={{ background: "var(--brand)", boxShadow: "var(--shadow-sm)" }}
      >
        <Sparkles size={13} /> = 0.75 · long-division step retrieved
      </div>
    </div>
  );
}

function MockTestMock() {
  return (
    <MockPanel>
      <div className="flex items-center justify-between mb-2">
        <span className="text-[12px] font-semibold" style={{ color: "var(--ink-900)" }}>Q. 12 of 30 · Geometry</span>
        <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-full" style={{ background: "var(--cobalt-50)", color: "var(--brand)" }}>
          Adaptive Lv 4
        </span>
      </div>
      <div className="h-1.5 rounded-full mb-2" style={{ background: "var(--fill-100)" }}>
        <div className="h-full rounded-full" style={{ width: "62%", background: "var(--brand)" }} />
      </div>
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold" style={{ color: "var(--success-tx)" }}>Difficulty adjusting live</span>
        <span style={{ color: "var(--fg-muted)" }}>Predicted percentile</span>
      </div>
    </MockPanel>
  );
}

function PracticeMock() {
  return (
    <MockPanel>
      <div className="flex items-center gap-2 mb-2">
        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" style={{ background: "var(--success-bg)", color: "var(--success-tx)" }}>HOTS</span>
        <span className="text-[12px]" style={{ color: "var(--ink-700)" }}>Fractions · Prime factorization</span>
      </div>
      <div className="flex items-center gap-2">
        <div
          className="flex-1 flex items-center justify-between rounded-[var(--r-sm)] px-2.5 py-1.5 text-[12px] font-semibold"
          style={{ border: "1px solid var(--success)", background: "var(--success-bg)", color: "var(--success-tx)" }}
        >
          Option B · (2³ × 3²) <CircleCheck size={14} />
        </div>
        <span className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold" style={{ background: "var(--fill-100)", color: "var(--fg-muted)" }}>C</span>
      </div>
    </MockPanel>
  );
}

function SolverMock() {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <MockPanel>
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[10px] font-bold tracking-wide" style={{ color: "var(--fg-muted)" }}>RAW PAPER / SCAN</span>
          <ScanLine size={13} style={{ color: "var(--fg-subtle)" }} />
        </div>
        <p className="text-[12px] italic mb-2" style={{ color: "var(--ink-700)" }}>&ldquo;Find perimeter of △ABC if…&rdquo;</p>
        <div className="h-1 rounded-full w-3/4" style={{ background: "var(--gold-100)" }} />
      </MockPanel>
      <div className="rounded-[var(--r-md)] px-3 py-2.5" style={{ background: "var(--gold-50)", border: "1.5px solid var(--gold-300)" }}>
        <span className="flex items-center gap-1 text-[10px] font-bold tracking-wide mb-1.5" style={{ color: "var(--gold-700)" }}>
          <CircleCheck size={12} /> STEP-BY-STEP SOLVED
        </span>
        <p className="text-[12px] font-semibold mb-2" style={{ color: "var(--ink-900)" }}>Step 1: Heron&apos;s formula → 48 cm</p>
        <div className="h-1 rounded-full" style={{ background: "var(--success)" }} />
      </div>
    </div>
  );
}

function CreatorMock() {
  return (
    <MockPanel>
      <div className="flex items-center justify-between mb-2 text-[12px]">
        <span style={{ color: "var(--ink-700)" }}>
          Difficulty: <b style={{ color: "oklch(0.5 0.2 290)" }}>Olympiad level</b>
        </span>
        <span className="font-bold" style={{ color: "var(--ink-900)" }}>25 questions</span>
      </div>
      <div className="h-1.5 rounded-full mb-2.5" style={{ background: "var(--fill-100)" }}>
        <div className="h-full rounded-full" style={{ width: "80%", background: "oklch(0.5 0.2 290)" }} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {["Class 7", "Number systems", "With explanations"].map((t) => (
          <span key={t} className="text-[11px] px-2 py-0.5 rounded" style={{ background: "var(--fill-100)", color: "var(--ink-700)" }}>{t}</span>
        ))}
        <span className="ml-auto text-[11px] font-semibold" style={{ color: "oklch(0.5 0.2 290)" }}>+ Create</span>
      </div>
    </MockPanel>
  );
}

function BrainMock() {
  const box = "w-8 h-8 rounded-[var(--r-sm)] flex items-center justify-center text-[14px] font-bold";
  return (
    <MockPanel className="flex items-center gap-2">
      <span className={box} style={{ background: "oklch(0.6 0.2 20)", color: "#fff" }}>17</span>
      <span style={{ color: "var(--fg-muted)" }}>×</span>
      <span className={box} style={{ background: "var(--fill-100)", color: "var(--ink-900)" }}>6</span>
      <span style={{ color: "var(--fg-muted)" }}>=</span>
      <span className={`${box} w-auto px-2.5`} style={{ border: "1.5px solid oklch(0.6 0.2 20)", color: "oklch(0.56 0.2 20)" }}>102</span>
      <div className="ml-auto text-right leading-tight">
        <p className="text-[9.5px] font-bold tracking-wide" style={{ color: "var(--fg-muted)" }}>MULTIPLIER</p>
        <p className="text-[13px] font-bold" style={{ color: "oklch(0.56 0.2 20)" }}>×3.5 combo!</p>
      </div>
    </MockPanel>
  );
}

function BattleMock() {
  return (
    <MockPanel className="flex items-center gap-2.5">
      <span className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold text-white" style={{ background: "var(--brand)" }}>You</span>
      <div className="leading-tight">
        <p className="text-[12px] font-bold" style={{ color: "var(--ink-900)" }}>You</p>
        <p className="text-[11px] font-semibold" style={{ color: "var(--success-tx)" }}>420 pts · streak 3</p>
      </div>
      <span className="mx-auto text-[11px] font-bold px-2.5 py-1 rounded-full" style={{ background: "var(--cobalt-50)", color: "var(--brand)" }}>VS</span>
      <div className="leading-tight text-right">
        <p className="text-[12px] font-bold" style={{ color: "var(--ink-900)" }}>AI opponent</p>
        <p className="text-[11px]" style={{ color: "var(--fg-muted)" }}>380 pts</p>
      </div>
      <span className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: "var(--cobalt-700)", color: "#fff" }}>
        <BrainCircuit size={15} />
      </span>
    </MockPanel>
  );
}

/* ── Data ──────────────────────────────────────────────────────────────── */
const TOOLS: Tool[] = [
  {
    id: "ai-tutor", tag: "RAG syllabus engine", tone: TONES.cobalt, Icon: Sparkles,
    title: "AI Tutor (RAG)",
    desc: "Retrieves the right textbook concept first, then breaks down multi-step problems — never guesses from memory.",
    cta: { label: "Chat with AI Tutor", href: "/tutor", Icon: MessageSquareText, style: "solid" },
    Mock: TutorMock,
  },
  {
    tag: "Live adaptive HUD", tone: TONES.cobalt, chip: { Icon: Timer, text: "14:52 left" }, Icon: ClipboardCheck,
    title: "Adaptive Mock Tests",
    desc: "Difficulty calibrates to your answers in real time, predicting your national percentile and medal range.",
    cta: { label: "Start Mock Test", href: "/tests", Icon: Play, style: "soft" },
    Mock: MockTestMock,
  },
  {
    tag: "Knowledge graph link", tone: TONES.green, chip: { Icon: Flame, text: "Daily streak" }, Icon: ListChecks,
    title: "Fresh Practice Per Concept",
    desc: "Targeted MCQs, HOTS problems and logical reasoning, generated from the weak spots in your knowledge graph.",
    cta: { label: "Practice Now", href: "/practice", Icon: ArrowRight, style: "soft" },
    Mock: PracticeMock,
  },
  {
    tag: "OCR & handwriting solver", tone: TONES.gold, chip: { Icon: Zap, text: "Answers in minutes" }, Icon: FileSearch,
    title: "Question Paper Solver",
    desc: "Upload any typed or scanned question paper and get step-by-step answers written for your class and board.",
    cta: { label: "Upload Paper Now", href: "/question-paper-solver", Icon: Upload, style: "gold" },
    info: "/ai-question-paper-solver",
    Mock: SolverMock, wide: true,
  },
  {
    tag: "Worksheet generator studio", tone: TONES.violet, chip: { Icon: Download, text: "PDF export ready" }, Icon: FilePlus2,
    title: "AI Question Creator",
    desc: "Upload your study material and get a custom practice set — choose class, question types and difficulty.",
    cta: { label: "Create Custom Test Paper", href: "/question-creator", Icon: Wand2, style: "soft" },
    Mock: CreatorMock, wide: true,
  },
  {
    tag: "Arcade cognitive trainer", tone: TONES.rose, chip: { Icon: Zap, text: "Reflex training" }, Icon: Gamepad2,
    title: "Brain Booster Games",
    desc: "Olympiads reward processing speed and working memory, not just rote knowledge. Quick games build split-second focus.",
    cta: { label: "Play Number Ninja", href: "/brain-booster/number-ninja", Icon: Play, style: "soft" },
    Mock: BrainMock, wide: true,
  },
  {
    tag: "1v1 battle arena", tone: TONES.cobalt, chip: { Icon: CircleCheck, text: "Round 3/5" }, Icon: Swords,
    title: "Olympiad Battle Arena",
    desc: "Answer the same Olympiad problems as an AI or a friend, then review mistakes together — losing never feels like losing.",
    cta: { label: "Enter Battle Arena", href: "/battle", Icon: Swords, style: "solid" },
    Mock: BattleMock, wide: true,
  },
];

/* ── Card ──────────────────────────────────────────────────────────────── */
function ctaStyle(style: CtaStyle): React.CSSProperties {
  if (style === "solid") return { background: "var(--brand)", color: "#fff" };
  if (style === "gold") return { background: "var(--gold-300)", color: "var(--ink-900)" };
  return { background: "var(--cobalt-50)", color: "var(--ink-900)" };
}

function ToolCard({ id, tag, tone, chip, Icon, title, desc, cta, info, Mock, wide }: Tool) {
  return (
    <article
      id={id}
      className={`scroll-mt-20 flex flex-col rounded-[var(--r-xl)] border border-[var(--line-200)] overflow-hidden transition-shadow hover:shadow-[var(--shadow-md)] ${
        wide ? "lg:col-span-3" : "lg:col-span-2"
      }`}
      style={{ background: "var(--surface)", boxShadow: "var(--shadow-sm)" }}
    >
      {/* Preview */}
      <div
        className="relative px-4 pt-4 pb-5 border-b border-[var(--line-200)] flex flex-col gap-4 min-h-[170px]"
        style={{ background: `linear-gradient(160deg, ${tone.tint} 0%, var(--paper) 100%)` }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-bold uppercase tracking-wide"
            style={{ background: "var(--surface)", border: "1px solid var(--line-200)", color: tone.accent }}
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: tone.accent }} />
            {tag}
          </span>
          {chip && (
            <span
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-bold whitespace-nowrap"
              style={{ background: tone.soft, color: tone.accent }}
            >
              <chip.Icon size={12} /> {chip.text}
            </span>
          )}
        </div>
        <div className="mt-auto">
          <Mock />
        </div>
      </div>

      {/* Body */}
      <div className="flex flex-col flex-1 p-4 sm:p-5">
        <h3
          className="flex items-center gap-2 font-bold text-[18px] mb-1.5 tracking-tight"
          style={{ fontFamily: "var(--font-display)", letterSpacing: "-0.01em", color: "var(--ink-900)" }}
        >
          <Icon size={19} style={{ color: tone.accent }} /> {title}
        </h3>
        <p className="text-[14px] leading-[1.6] mb-5" style={{ color: "var(--ink-700)" }}>{desc}</p>
        <div className="mt-auto flex gap-2">
          <Link
            href={cta.href}
            className="flex-1 flex items-center justify-between gap-2 px-4 py-3 rounded-[var(--r-md)] text-[14px] font-semibold transition-opacity hover:opacity-90"
            style={ctaStyle(cta.style)}
          >
            {cta.label} <cta.Icon size={17} />
          </Link>
          {info && (
            <Link
              href={info}
              aria-label={`Learn how ${title} works`}
              className="w-12 flex items-center justify-center rounded-[var(--r-md)] border border-[var(--line-200)] hover:bg-[var(--fill-100)]"
              style={{ color: "var(--fg-muted)" }}
            >
              <Info size={17} />
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

/* ── Section ───────────────────────────────────────────────────────────── */
export function PopularTools() {
  return (
    <section id="platform" className="scroll-mt-20 py-12 sm:py-20 px-5 sm:px-8" style={{ background: "var(--paper)" }}>
      <div className="max-w-[1160px] mx-auto">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-5 pb-6 mb-8 border-b border-[var(--line-200)]">
          <div>
            <span
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wide mb-4"
              style={{ background: "var(--cobalt-50)", border: "1px solid var(--cobalt-100)", color: "var(--brand)" }}
            >
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: "var(--brand)" }} />
              Instant practice engines
            </span>
            <h2
              className="font-bold leading-[1.1] tracking-tight mb-2"
              style={{ fontFamily: "var(--font-display)", letterSpacing: "-0.03em", color: "var(--ink-900)", fontSize: "clamp(28px, 4.2vw, 42px)" }}
            >
              Popular tools.{" "}
              <span
                style={{
                  background: "linear-gradient(90deg, var(--brand), oklch(0.55 0.2 290))",
                  WebkitBackgroundClip: "text",
                  backgroundClip: "text",
                  color: "transparent",
                }}
              >
                Ready in one click.
              </span>
            </h2>
            <p className="text-[15px] leading-[1.6]" style={{ color: "var(--ink-700)" }}>
              Interactive engines calibrated for Olympiad, CBSE and ICSE question formats.
            </p>
          </div>
          <div
            className="self-start md:self-auto inline-flex items-center gap-3 px-3.5 py-2 rounded-full border border-[var(--line-200)]"
            style={{ background: "var(--surface)", boxShadow: "var(--shadow-xs)" }}
          >
            <span className="w-6 h-6 rounded-full flex items-center justify-center text-[12px] font-bold" style={{ background: "var(--gold-100)", color: "var(--gold-700)" }}>
              {TOOLS.length}
            </span>
            <span className="text-[13px] font-semibold" style={{ color: "var(--ink-900)" }}>Interactive engines</span>
            <span className="inline-flex items-center gap-1 text-[12px] font-semibold" style={{ color: "var(--success-tx)" }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: "var(--success)" }} /> All available
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-4 sm:gap-5">
          {TOOLS.map((t) => (
            <ToolCard key={t.title} {...t} />
          ))}
        </div>
      </div>
    </section>
  );
}
