// File verification + LOCAL text extraction. Text-based PDFs, DOCX and DOC
// are read here without any AI call; only images and scanned PDF pages are
// passed on to a vision model (as attachments). This is the main
// token-saving step of the feature.

import "server-only";
import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";
import { verifyFileBytes, FileRejectedError } from "@/lib/question-paper/file-check";
import { slicePdf } from "@/lib/question-paper/pdf";
import { MIME_BY_FORMAT, type FileFormat } from "./constants";
import type { Attachment } from "./llm";

export { FileRejectedError };

/** PDF pages with fewer non-space characters than this are treated as scanned. */
const SCANNED_PAGE_CHARS = 30;
export const MAX_PDF_PAGES = 40;
/** Scanned pages sent to the vision model per upload — bounds image tokens. */
export const MAX_SCANNED_PAGES = 15;

export interface ExtractedFile {
  name: string;
  text: string;
  attachments: Attachment[];
  notes: string[];
}

function startsWith(bytes: Uint8Array, sig: number[], at = 0): boolean {
  return sig.every((b, i) => bytes[at + i] === b);
}

/** Confirms the bytes match the declared format. Never trusts the extension or MIME type. */
export async function verifyFormat(bytes: Uint8Array, fmt: FileFormat, maxBytes: number): Promise<void> {
  if (bytes.byteLength === 0) throw new FileRejectedError("The file is empty.");
  if (bytes.byteLength > maxBytes) throw new FileRejectedError(`The file is larger than ${Math.round(maxBytes / 1048576)} MB.`);
  switch (fmt) {
    case "jpg": case "jpeg":
      if (!startsWith(bytes, [0xff, 0xd8, 0xff])) throw new FileRejectedError("This is not a valid JPG image.");
      return;
    case "png":
      if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) throw new FileRejectedError("This is not a valid PNG image.");
      return;
    case "webp":
      if (!startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) || !startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
        throw new FileRejectedError("This is not a valid WEBP image.");
      }
      return;
    case "doc":
      if (!startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
        throw new FileRejectedError("This is not a valid Word (.doc) document.");
      }
      return;
    case "pdf": case "docx":
      if (bytes.byteLength > 15 * 1048576) throw new FileRejectedError("The file is larger than 15 MB.");
      return verifyFileBytes(bytes, fmt);
  }
}

/** Collapses whitespace and drops empty / page-number-only lines. */
export function tidy(text: string): string {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l) => l && !/^(page\s*)?\d{1,3}(\s*(of|\/)\s*\d{1,3})?$/i.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

/**
 * Removes lines repeated across files/pages (headers, footers, the same
 * notes uploaded twice). Short lines (< 25 chars) are kept: they are often
 * table cells or list items that legitimately repeat.
 */
export function dedupeLines(texts: string[]): string[] {
  const seen = new Set<string>();
  return texts.map((t) =>
    t.split("\n").filter((line) => {
      if (line.length < 25) return true;
      const key = line.toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).join("\n"),
  );
}

async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new FileRejectedError(`This PDF has ${pdf.numPages} pages. The limit is ${MAX_PDF_PAGES}; please split it.`);
    }
    const { text } = await extractText(pdf, { mergePages: false });
    return text;
  } catch (err) {
    if (err instanceof FileRejectedError) throw err;
    if ((err as { name?: string })?.name === "PasswordException") {
      throw new FileRejectedError("This PDF is password-protected. Remove the password and upload it again.");
    }
    throw new FileRejectedError("This PDF is damaged or can't be read.");
  }
}

/**
 * Best-effort text from a legacy binary .doc (Word 97–2003). There is no
 * maintained pure-JS parser, so this pulls readable runs out of the file
 * (Word stores body text as UTF-16LE or 8-bit). The AI analysis step
 * ignores leftover formatting noise. Rejected if too little text is found.
 */
export function docText(bytes: Uint8Array): string {
  const pick = (decoded: string) =>
    (decoded.match(/[\p{L}\p{N}\p{P}\p{Zs}]{6,}/gu) ?? [])
      .map((s) => s.trim())
      .filter((s) => /\p{L}{2,}/u.test(s) && !/^(Times New Roman|Arial|Calibri|Symbol|Normal|Heading \d|Default Paragraph Font|Microsoft|Root Entry|WordDocument|SummaryInformation|DocumentSummaryInformation|CompObj)/i.test(s));
  const utf16 = pick(new TextDecoder("utf-16le", { fatal: false }).decode(bytes.byteLength % 2 ? bytes.subarray(0, bytes.byteLength - 1) : bytes));
  const latin = pick(new TextDecoder("windows-1252", { fatal: false }).decode(bytes));
  const words = (l: string[]) => l.join(" ").split(/\s+/).filter((w) => /^\p{L}{3,}$/u.test(w)).length;
  return (words(utf16) >= words(latin) ? utf16 : latin).join("\n");
}

export async function extractFile(name: string, fmt: FileFormat, bytes: Uint8Array): Promise<ExtractedFile> {
  const out: ExtractedFile = { name, text: "", attachments: [], notes: [] };
  switch (fmt) {
    case "jpg": case "jpeg": case "png": case "webp":
      out.attachments.push({ mime: MIME_BY_FORMAT[fmt], data: bytes });
      return out;
    case "docx": {
      try {
        const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
        out.text = tidy(value);
      } catch {
        throw new FileRejectedError("This Word document is damaged and can't be opened.");
      }
      return out;
    }
    case "doc":
      out.text = tidy(docText(bytes));
      if (out.text.replace(/\s+/g, "").length < 80) {
        throw new FileRejectedError("We couldn't read text from this old Word (.doc) file. Please save it as .docx or PDF and upload again.");
      }
      return out;
    case "pdf": {
      const pages = await pdfPages(bytes);
      const scanned = pages.map((t, i) => ({ page: i + 1, chars: t.replace(/\s+/g, "").length }))
        .filter((p) => p.chars < SCANNED_PAGE_CHARS).map((p) => p.page);
      out.text = tidy(pages.map((t, i) => (scanned.includes(i + 1) ? "" : t)).join("\n"));
      if (scanned.length) {
        const send = scanned.slice(0, MAX_SCANNED_PAGES);
        if (scanned.length > send.length) out.notes.push(`Only the first ${send.length} scanned pages of ${name} were read.`);
        try {
          const data = send.length === pages.length ? bytes : await slicePdf(bytes, send);
          out.attachments.push({ mime: "application/pdf", data });
        } catch {
          // Can't slice (e.g. encrypted); send whole if small enough.
          if (pages.length <= MAX_SCANNED_PAGES) out.attachments.push({ mime: "application/pdf", data: bytes });
          else out.notes.push(`Scanned pages of ${name} couldn't be read.`);
        }
      }
      return out;
    }
  }
}
