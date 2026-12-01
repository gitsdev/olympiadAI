// Question Creator — shared enums, labels and defaults. Client-safe.
// Runtime limits (counts, sizes, formats, classes, types) come from the
// qc_settings row (admin panel); the values here are only fallbacks used
// when that row can't be read.

export const QUESTION_TYPES = [
  "mcq", "msq", "tf", "fib", "match", "ar", "odd", "seq", "short", "long", "num", "case", "diagram",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const TYPE_LABELS: Record<QuestionType, string> = {
  mcq: "Multiple Choice",
  msq: "Multiple Select",
  tf: "True or False",
  fib: "Fill in the Blanks",
  match: "Match the Following",
  ar: "Assertion & Reason",
  odd: "Odd One Out",
  seq: "Sequence & Ordering",
  short: "Short Answer",
  long: "Long Answer",
  num: "Numerical Problem",
  case: "Case-Based",
  diagram: "Diagram-Based",
};

export const DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type QcDifficulty = (typeof DIFFICULTIES)[number];
export const DIFFICULTY_LABELS: Record<QcDifficulty, string> = { easy: "Easy", medium: "Medium", hard: "Hard" };

export const BOARDS = ["CBSE", "ICSE", "SOF", "General"] as const;
export type QcBoard = (typeof BOARDS)[number];

export const FILE_FORMATS = ["jpg", "jpeg", "png", "webp", "pdf", "doc", "docx"] as const;
export type FileFormat = (typeof FILE_FORMATS)[number];

export const MIME_BY_FORMAT: Record<FileFormat, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export const PRESET_COUNTS = [10, 20, 30, 50] as const;

/** Questions per credit unit: a set costs price × ceil(count / UNIT_SIZE). */
export const CREDIT_UNIT_SIZE = 10;

/** The four standard Assertion–Reason choices. Stored once here, never generated (saves tokens). */
export const AR_OPTIONS = [
  "Both A and R are true, and R is the correct explanation of A.",
  "Both A and R are true, but R is not the correct explanation of A.",
  "A is true, but R is false.",
  "A is false, but R is true.",
] as const;

export interface QcPublicSettings {
  enabled: boolean;
  minQuestions: number;
  maxQuestions: number;
  maxFileMb: number;
  maxFiles: number;
  allowedFormats: FileFormat[];
  allowedClasses: number[];
  allowedTypes: QuestionType[];
  dailySetsLimit: number;
  dailyRegenLimit: number;
  /** Credits per CREDIT_UNIT_SIZE questions; null = free right now. */
  creditsPerUnit: number | null;
}

export const DEFAULT_SETTINGS: QcPublicSettings = {
  enabled: true,
  minQuestions: 5,
  maxQuestions: 50,
  maxFileMb: 10,
  maxFiles: 5,
  allowedFormats: [...FILE_FORMATS],
  allowedClasses: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  allowedTypes: [...QUESTION_TYPES],
  dailySetsLimit: 10,
  dailyRegenLimit: 30,
  creditsPerUnit: null,
};

export function creditCost(count: number, creditsPerUnit: number | null): number {
  if (!creditsPerUnit) return 0;
  return creditsPerUnit * Math.ceil(count / CREDIT_UNIT_SIZE);
}

export function formatOf(fileName: string): FileFormat | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return (FILE_FORMATS as readonly string[]).includes(ext) ? (ext as FileFormat) : null;
}

/* ── Generation config (validated on the server with zod) ─────────── */
export interface GenerationConfig {
  /** Per-difficulty counts; their sum is the total. */
  counts: Record<QcDifficulty, number>;
  /** Selected types, or "auto" to let the AI choose suitable ones. */
  types: QuestionType[] | "auto";
  includeAnswers: boolean;
  includeExplanations: boolean;
  includeMarks: boolean;
}

export function totalOf(counts: Record<QcDifficulty, number>): number {
  return counts.easy + counts.medium + counts.hard;
}

/* ── Stored question shape (as returned by the API) ───────────────── */
export interface MatchOptions { left: string[]; right: string[] }

export interface QcQuestion {
  id: string;
  question_number: number;
  question_type: QuestionType;
  difficulty: QcDifficulty;
  topic: string | null;
  question_text: string;
  /** string[] for choice/ordering types, {left,right} for match, null otherwise. */
  options: string[] | MatchOptions | null;
  /**
   * mcq/odd/case/diagram/ar: number (index) · msq: number[] · tf: boolean
   * fib/num/short/long: string · match: number[] (right index per left row)
   * seq: number[] (option indexes in correct order)
   */
  correct_answer: number | number[] | boolean | string;
  explanation: string | null;
  marks: number | null;
}

export interface QcSubtopic { name: string; notes: string }

export type SessionStatus =
  | "uploading" | "analysing" | "ready" | "generating" | "generated" | "partial" | "failed" | "unreadable";

export interface QcSession {
  id: string;
  title: string;
  subject: string | null;
  class_level: number | null;
  board: QcBoard | null;
  topic: string | null;
  summary: string | null;
  subtopics: QcSubtopic[];
  has_diagrams: boolean;
  source_files: { name: string; size: number; ext: FileFormat }[];
  config: Partial<GenerationConfig>;
  total_questions: number;
  status: SessionStatus;
  status_message: string | null;
  saved: boolean;
  created_at: string;
  updated_at: string;
}

/** Columns safe to send to the browser. */
export const PUBLIC_SESSION_COLUMNS =
  "id,title,subject,class_level,board,topic,summary,subtopics,has_diagrams,source_files,config,total_questions,status,status_message,saved,created_at,updated_at";
export const PUBLIC_QUESTION_COLUMNS =
  "id,question_number,question_type,difficulty,topic,question_text,options,correct_answer,explanation,marks";
