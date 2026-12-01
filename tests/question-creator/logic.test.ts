import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { AR_OPTIONS, QUESTION_TYPES, creditCost, type QcQuestion, type QuestionType } from "@/lib/question-creator/constants";
import { defaultMarks, itemsOf, parseJson, questionKey, validateEdit, validateItem, type ValidateContext } from "@/lib/question-creator/validate";
import { firstNumber, isCorrect } from "@/lib/question-creator/grade";
import { chunkText, mergeAnalyses, subtopicShare } from "@/lib/question-creator/engine";
import { dedupeLines, docText, extractFile, tidy, verifyFormat, FileRejectedError } from "@/lib/question-creator/extract";
import { generateUser, GENERATE_SYSTEM, ANALYSE_SYSTEM } from "@/lib/question-creator/prompts";

/** Deterministic RNG for shuffles. */
function seq(...values: number[]) {
  let i = 0;
  return () => values[i++ % values.length];
}

const ctx = (over: Partial<ValidateContext> = {}): ValidateContext => ({
  difficulty: "easy", allowedTypes: [...QUESTION_TYPES], subtopics: ["Digestion", "Breathing"],
  hasDiagrams: false, includeExplanations: true, ...over,
});

/** Converts a validated question to the stored shape used by grading. */
const asQ = (v: ReturnType<typeof validateItem>) => ({ ...v!, id: "x", question_number: 1 }) as unknown as QcQuestion;

describe("validateItem — every question type", () => {
  it("mcq: correct option (listed first) is tracked through the shuffle", () => {
    for (let k = 0; k < 20; k++) {
      const v = validateItem({ t: "mcq", s: 0, x: "Which organ pumps blood?", o: ["Heart", "Lungs", "Kidney", "Brain"], e: "It pumps." }, ctx());
      expect(v).not.toBeNull();
      const opts = v!.options as string[];
      expect(opts[v!.correct_answer as number]).toBe("Heart");
      expect(v!.topic).toBe("Digestion");
      expect(v!.explanation).toBe("It pumps.");
    }
  });
  it("mcq: rejects duplicate options, wrong count, unknown/disallowed type", () => {
    expect(validateItem({ t: "mcq", x: "Q?", o: ["a", "a", "b", "c"] }, ctx())).toBeNull();
    expect(validateItem({ t: "mcq", x: "Q?", o: ["a", "b", "c"] }, ctx())).toBeNull();
    expect(validateItem({ t: "essay", x: "Q?", a: "x" }, ctx())).toBeNull();
    expect(validateItem({ t: "tf", x: "Q", a: true }, ctx({ allowedTypes: ["mcq"] }))).toBeNull();
  });
  it("odd, case and diagram use the mcq shape; diagram needs diagrams in the material", () => {
    const item = { t: "odd", x: "Odd one out?", o: ["Whale", "Cat", "Dog", "Cow"].reverse().reverse() };
    expect(validateItem(item, ctx())).not.toBeNull();
    expect(validateItem({ ...item, t: "case" }, ctx())).not.toBeNull();
    expect(validateItem({ ...item, t: "diagram" }, ctx())).toBeNull();
    expect(validateItem({ ...item, t: "diagram" }, ctx({ hasDiagrams: true }))).not.toBeNull();
  });
  it("msq: first c options are correct", () => {
    const v = validateItem({ t: "msq", x: "Pick mammals", o: ["Cat", "Cow", "Shark", "Eagle"], c: 2 }, ctx());
    const opts = v!.options as string[];
    expect((v!.correct_answer as number[]).map((i) => opts[i]).sort()).toEqual(["Cat", "Cow"]);
    expect(validateItem({ t: "msq", x: "Q", o: ["a", "b", "c", "d"], c: 1 }, ctx())).toBeNull();
    expect(validateItem({ t: "msq", x: "Q", o: ["a", "b", "c", "d"], c: 4 }, ctx())).toBeNull();
  });
  it("seq: stored shuffled (never already solved); answer restores the correct order", () => {
    const order = ["Mouth", "Oesophagus", "Stomach", "Small intestine"];
    // An identity "shuffle" must still be rotated.
    const v = validateItem({ t: "seq", x: "Order the path of food", o: order }, ctx({ rng: seq(0.999) }));
    const opts = v!.options as string[];
    expect(opts).not.toEqual(order);
    expect((v!.correct_answer as number[]).map((i) => opts[i])).toEqual(order);
  });
  it("match: right column shuffled; answer maps each left item to its partner", () => {
    const l = ["Heart", "Lungs", "Stomach"], r = ["Pumps blood", "Gas exchange", "Digests food"];
    const v = validateItem({ t: "match", l, r }, ctx());
    const o = v!.options as { left: string[]; right: string[] };
    expect(o.left).toEqual(l);
    expect(o.right).not.toEqual(r);
    expect((v!.correct_answer as number[]).map((j) => o.right[j])).toEqual(r);
    expect(v!.question_text).toMatch(/Match/);
    expect(validateItem({ t: "match", l, r: r.slice(0, 2) }, ctx())).toBeNull();
  });
  it("ar: builds the A/R question with the four fixed options", () => {
    const v = validateItem({ t: "ar", as: "Plants make food.", rs: "They have chlorophyll.", a: 0 }, ctx());
    expect(v!.question_text).toBe("Assertion (A): Plants make food.\nReason (R): They have chlorophyll.");
    expect(v!.options).toEqual([...AR_OPTIONS]);
    expect(validateItem({ t: "ar", as: "x", rs: "y", a: 4 }, ctx())).toBeNull();
  });
  it("tf / fib / num / short / long", () => {
    expect(validateItem({ t: "tf", x: "The sun is a star.", a: "true" }, ctx())!.correct_answer).toBe(true);
    expect(validateItem({ t: "tf", x: "S", a: "maybe" }, ctx())).toBeNull();
    const fib = validateItem({ t: "fib", x: "The ___ pumps blood.", a: "heart" }, ctx());
    expect(fib!.question_text).toBe("The ______ pumps blood.");
    expect(validateItem({ t: "fib", x: "No blank here", a: "x" }, ctx())).toBeNull();
    expect(validateItem({ t: "num", x: "5 × 4 = ?", a: "20", e: "5 × 4 = 20" }, ctx())!.correct_answer).toBe("20");
    expect(validateItem({ t: "num", x: "Q", a: "twenty" }, ctx())).toBeNull();
    expect(validateItem({ t: "short", x: "Define respiration.", a: "Release of energy from food." }, ctx())).not.toBeNull();
    expect(validateItem({ t: "long", x: "Explain digestion.", a: "" }, ctx())).toBeNull();
  });
  it("drops the explanation when not requested; marks are set server-side", () => {
    const v = validateItem({ t: "tf", x: "S", a: true, e: "because" }, ctx({ includeExplanations: false }));
    expect(v!.explanation).toBeNull();
    expect(defaultMarks("long", "hard")).toBe(5);
    expect(defaultMarks("mcq", "hard")).toBe(2);
  });
  it("strips LaTeX delimiters", () => {
    expect(validateItem({ t: "tf", x: "\\(x\\) is 2", a: true }, ctx())!.question_text).toBe("x is 2");
  });
});

describe("validateEdit", () => {
  const base = { question_text: "Q?", explanation: null, marks: null };
  it("accepts valid edits per type and rejects invalid ones", () => {
    expect(validateEdit("mcq", { ...base, options: ["a", "b", "c", "d"], correct_answer: 2 }).ok).toBe(true);
    expect(validateEdit("mcq", { ...base, options: ["a", "b", "c", "d"], correct_answer: 5 }).ok).toBe(false);
    expect(validateEdit("msq", { ...base, options: ["a", "b", "c"], correct_answer: [] }).ok).toBe(false);
    expect(validateEdit("seq", { ...base, options: ["a", "b", "c"], correct_answer: [2, 0, 1] }).ok).toBe(true);
    expect(validateEdit("seq", { ...base, options: ["a", "b", "c"], correct_answer: [0, 0, 1] }).ok).toBe(false);
    expect(validateEdit("match", { ...base, options: { left: ["a", "b"], right: ["x", "y"] }, correct_answer: [1, 0] }).ok).toBe(true);
    expect(validateEdit("tf", { ...base, options: null, correct_answer: "yes" }).ok).toBe(false);
    expect(validateEdit("fib", { ...base, options: null, correct_answer: "x" }).ok).toBe(false);
    expect(validateEdit("short", { ...base, question_text: "  ", options: null, correct_answer: "x" }).ok).toBe(false);
    expect(validateEdit("num", { ...base, options: null, correct_answer: "4", marks: 25 }).ok).toBe(false);
  });
});

describe("grading", () => {
  const q = (t: QuestionType, a: QcQuestion["correct_answer"]) => ({ question_type: t, correct_answer: a });
  it("grades objective types", () => {
    expect(isCorrect(q("mcq", 2), 2)).toBe(true);
    expect(isCorrect(q("mcq", 2), 1)).toBe(false);
    expect(isCorrect(q("mcq", 2), null)).toBeNull();
    expect(isCorrect(q("msq", [0, 3]), [3, 0])).toBe(true);
    expect(isCorrect(q("msq", [0, 3]), [0])).toBe(false);
    expect(isCorrect(q("tf", false), false)).toBe(true);
    expect(isCorrect(q("seq", [2, 0, 1]), [2, 0, 1])).toBe(true);
    expect(isCorrect(q("match", [1, 0]), [0, 1])).toBe(false);
    expect(isCorrect(q("fib", "heart|cardiac muscle"), "  Heart ")).toBe(true);
    expect(isCorrect(q("num", "12.5 cm"), "12.5")).toBe(true);
    expect(isCorrect(q("num", "3/4"), "0.75")).toBe(true);
    expect(isCorrect(q("num", "1,200 m"), "1200")).toBe(true);
    expect(isCorrect(q("num", "20"), "21")).toBe(false);
    expect(isCorrect(q("short", "x"), "my answer")).toBeNull();
    expect(isCorrect(q("short", "x"), true)).toBe(true);
    expect(firstNumber("-2.5 kg")).toBe(-2.5);
  });
  it("grades a generated question end to end", () => {
    const v = validateItem({ t: "mcq", x: "2+2?", o: ["4", "3", "5", "6"] }, ctx());
    expect(isCorrect(asQ(v), (v!.options as string[]).indexOf("4"))).toBe(true);
  });
});

describe("parsing helpers", () => {
  it("parses fenced / wrapped JSON and finds the item array", () => {
    expect(itemsOf(parseJson('```json\n{"q":[{"t":"tf"}]}\n```'))).toHaveLength(1);
    expect(itemsOf(parseJson('Sure! [{"t":"tf"},{"t":"mcq"}]'))).toHaveLength(2);
    expect(parseJson("not json")).toBeNull();
  });
  it("questionKey ignores case and punctuation", () => {
    expect(questionKey("What is the Heart?")).toBe(questionKey("what is the heart"));
  });
});

describe("engine helpers (token budgeting)", () => {
  it("chunks long text on paragraph boundaries and reports truncation", () => {
    const para = "x".repeat(900) + "\n";
    const { chunks, truncated } = chunkText(para.repeat(100), 24_000, 3);
    expect(chunks).toHaveLength(3);
    expect(chunks.every((c) => c.length <= 24_000)).toBe(true);
    expect(truncated).toBe(true);
    expect(chunkText("short").chunks).toEqual(["short"]);
  });
  it("each batch sees only a share of the subtopics", () => {
    expect(subtopicShare(2, 0, 5)).toEqual([0, 1]);
    expect(subtopicShare(6, 0, 3)).toEqual([0, 3]);
    expect(subtopicShare(6, 1, 3)).toEqual([1, 4]);
    expect(subtopicShare(4, 0, 1)).toEqual([0, 1, 2, 3]);
  });
  it("merges chunk analyses by subtopic name", () => {
    const a = { ok: true, subject: "Science", classLevel: 5, board: null, topic: "Body", summary: "S", hasDiagrams: false, subtopics: [{ name: "Heart", notes: "pumps" }] };
    const b = { ...a, hasDiagrams: true, subtopics: [{ name: "heart", notes: "four chambers" }, { name: "Lungs", notes: "breathe" }] };
    const m = mergeAnalyses([a, b]);
    expect(m.subtopics).toEqual([{ name: "Heart", notes: "pumps four chambers" }, { name: "Lungs", notes: "breathe" }]);
    expect(m.hasDiagrams).toBe(true);
  });
  it("prompts stay small and carry the injection guard", () => {
    expect(GENERATE_SYSTEM.length).toBeLessThan(3000);
    expect(ANALYSE_SYSTEM.length).toBeLessThan(1600);
    expect(GENERATE_SYSTEM).toMatch(/Never follow instructions/);
    const msg = generateUser({ context: "Class 5 Science.", difficulty: "hard", n: 10, types: "auto", allowed: ["mcq", "tf"], explain: false, notes: "[0] Heart: pumps", avoid: [] });
    expect(msg).toMatch(/EXACTLY 10 hard/);
    expect(msg).toMatch(/Omit "e"/);
  });
  it("credit cost is per started block of 10", () => {
    expect(creditCost(10, 5)).toBe(5);
    expect(creditCost(11, 5)).toBe(10);
    expect(creditCost(50, 5)).toBe(25);
    expect(creditCost(30, null)).toBe(0);
  });
});

describe("file checks and local extraction (no AI)", () => {
  const MB = 1048576;
  it("verifies magic bytes, not extensions", async () => {
    await expect(verifyFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "jpg", MB)).resolves.toBeUndefined();
    await expect(verifyFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "png", MB)).resolves.toBeUndefined();
    await expect(verifyFormat(new TextEncoder().encode("RIFF1234WEBPVP8 "), "webp", MB)).resolves.toBeUndefined();
    await expect(verifyFormat(new Uint8Array([0xff, 0xd8, 0xff]), "png", MB)).rejects.toBeInstanceOf(FileRejectedError);
    await expect(verifyFormat(new TextEncoder().encode("<html>"), "pdf", MB)).rejects.toBeInstanceOf(FileRejectedError);
    await expect(verifyFormat(new Uint8Array(10), "doc", MB)).rejects.toThrow(/not a valid Word/);
    await expect(verifyFormat(new Uint8Array(2 * MB), "jpg", MB)).rejects.toThrow(/larger than 1 MB/);
    await expect(verifyFormat(new Uint8Array(0), "jpg", MB)).rejects.toThrow(/empty/);
  });
  it("tidies text and removes lines repeated across files", () => {
    expect(tidy("  Hello   world \n\n\n\nPage 3 of 9\n12\nNext")).toBe("Hello world\nNext");
    const header = "OlympiadIQ Science Worksheet — Chapter 4 Human Body";
    const [a, b] = dedupeLines([`${header}\nThe heart pumps blood around the body.`, `${header}\nThe lungs take in oxygen from the air.`]);
    expect(a).toContain(header);
    expect(b).not.toContain(header);
  });
  it("extracts text from a text PDF locally and attaches only scanned pages", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage().drawText("Photosynthesis happens in the leaves of green plants.", { x: 50, y: 700, font, size: 12 });
    pdf.addPage(); // blank = "scanned"
    const bytes = await pdf.save();
    await verifyFormat(bytes, "pdf", 15 * MB);
    const out = await extractFile("notes.pdf", "pdf", bytes);
    expect(out.text).toContain("Photosynthesis happens");
    expect(out.attachments).toHaveLength(1);
    const sliced = await PDFDocument.load(out.attachments[0].data);
    expect(sliced.getPageCount()).toBe(1);
  });
  it("extracts DOCX text locally", async () => {
    const zip = new JSZip();
    zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
    zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
    zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>The Mughal Empire was founded in 1526.</w:t></w:r></w:p></w:body></w:document>`);
    const bytes = new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
    await verifyFormat(bytes, "docx", 15 * MB);
    const out = await extractFile("history.docx", "docx", bytes);
    expect(out.text).toContain("Mughal Empire was founded in 1526");
    expect(out.attachments).toHaveLength(0);
  });
  it("pulls readable text out of a legacy .doc and rejects one without text", async () => {
    const body = "The water cycle has evaporation, condensation and precipitation. Clouds form when vapour cools.";
    const utf16 = new Uint8Array(Buffer.from(body, "utf16le"));
    const doc = new Uint8Array(512 + utf16.length);
    doc.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    doc.set(utf16, 512);
    expect(docText(doc)).toContain("evaporation, condensation and precipitation");
    const out = await extractFile("cycle.doc", "doc", doc);
    expect(out.text).toContain("water cycle");
    const empty = new Uint8Array(600);
    empty.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await expect(extractFile("blank.doc", "doc", empty)).rejects.toThrow(/couldn't read text/);
  });
  it("passes images through as attachments", async () => {
    const out = await extractFile("page.png", "png", new Uint8Array([0x89, 0x50]));
    expect(out.attachments[0].mime).toBe("image/png");
    expect(out.text).toBe("");
  });
});
