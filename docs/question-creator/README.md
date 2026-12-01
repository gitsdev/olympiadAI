# Question Creator by OlympiadIQ

*Upload. Generate. Practice.* Students upload study material (JPG/JPEG/PNG/WEBP, PDF, DOC/DOCX). The AI reads it and creates practice questions from it. Students can preview, edit, regenerate, save and practise them.

## Flow

1. `POST /api/question-creator/sessions` checks the count, size and format against the admin settings, then returns one signed upload URL per file. Files go straight into the **private** `question-creator` bucket.
2. `POST …/sessions/[id]/analyse`:
   - Downloads the files and verifies their **magic bytes**.
   - Extracts text **locally**: unpdf for PDFs, mammoth for DOCX, a best-effort reader for legacy DOC.
   - Removes duplicate lines across files.
   - Runs one AI analysis per ≤24k characters, at most 3 calls. Only images and scanned PDF pages (up to 15) go to a vision model.
   - Saves the result: subject, class, board, topic, a summary and notes per subtopic.
   - **Deletes the uploaded files.** Every later step uses only the notes.
3. The student reviews the analysis and can correct subject, class, board and topic. They then choose the count (10/20/30/50 or custom), the difficulty (Easy/Medium/Hard/Mixed with a per-level split), the question types (any of 13, Select all, or Automatic) and the options (answer key, explanations, marks).
4. `POST …/generate` takes an atomic status lock, so double clicks are rejected. It then charges credits and generates the questions in parallel batches of up to 10, adding top-up rounds until the count is exact or the deadline hits. Every item is validated against a strict per-type schema and checked for duplicates, then saved.
   - **Incomplete sets are refunded in full** and marked "partial". The student is never told a partial set succeeded.
5. Preview supports edit, regenerate one question, delete, show/hide the answer or explanation, save the set, practise, and generate another set.
6. Practice: question palette, previous/next, mark for review, submit, score, review (with an incorrect-only filter) and retake. Short and long answers are self-assessed against the model answer. Auto-graded results go into the existing `test_attempts`, `performance_metrics` and readiness score.

## How tokens are kept low

| Technique | Where |
|---|---|
| Text PDFs, DOCX and DOC are extracted locally with **no AI call**. Only images and scanned pages use vision. | `extract.ts` |
| The material is sent to the AI **once**. After that, the compact notes (≤180 words per subtopic) are the only context. "Generate another set" clones the notes and never re-analyses. | `analyse`, `clone` |
| Each generation batch gets only **its share of the subtopics**. | `engine.ts → subtopicShare` |
| Compact output keys (`t,s,x,o,a,…`). Explanations are only requested when enabled. Marks are set on the server (0 tokens). The four Assertion–Reason options are fixed on the server. | `prompts.ts`, `validate.ts` |
| For choice and ordering questions the model lists the **correct option first** or the items **in the correct order**, and the server shuffles them. This means no index tokens, and it removes "wrong option marked" errors. | `validate.ts` |
| Regenerating a question sends only that question's subtopic notes and ≤12 short "don't repeat" stems. | `regenerateOne` |
| The provider chain is cheapest first: Gemini flash-lite, Groq, Gemini flash. Claude Haiku is a paid last resort. | `llm.ts` |

Every AI call is logged in `qc_generation_logs` with tokens, providers and estimated USD. The admin page shows **tokens per question**.

## Credits

- Feature key `question_creator`, priced as **credits per 10 questions**. Set the price under `/admin/credits/pricing`; it stays free until enabled there.
- A set of N questions costs `price × ceil(N/10)`, charged as **one** atomic ledger entry by `credit_deduct_units` (migration 027, built on `credit_apply`). The idempotency key is `qc-<session>-<requestId>`, so retries are never charged twice.
- Refunds go through the existing `refundFailedStart` → `credit_reverse_usage`. Admins are not charged. Regenerating a single question is free, with a daily limit.

## Admin (`/admin/question-creator`)

- **Settings:** enable or disable the feature; min and max questions; max file MB (≤15); max files; formats; classes; question types; daily set and regeneration limits.
- **Stats:** sets, students, questions generated, failures and partials, tokens, tokens per question, estimated AI cost, credits charged, providers used, and recent failures.

## Deploy

1. Run `supabase/migrations/027_question_creator.sql` in the Supabase SQL editor. It is safe to re-run. It creates the `qc_*` tables, RLS, the private bucket, the settings row, the feature row and `credit_deduct_units`.
2. Environment variables: the existing `GEMINI_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_*` are reused. Optionally set `QC_FALLBACK_MODEL` to override `claude-haiku-5-5`. No new services are needed.
3. Deploy. `analyse` and `generate` use `maxDuration = 300` (Vercel Hobby with Fluid compute). Generation stops at 200 s, so the refund always runs.
4. Optional: set a price in `/admin/credits/pricing`.

## Security

- All routes require sign-in and email verification (`requireUser`).
- Every write uses the service role after an ownership check. RLS limits reads to the owner, and logs are admin-only.
- Files are checked by their bytes; client names and MIME types are never trusted. Macro-enabled DOCX files are rejected. Files are stored privately, with per-session paths, and deleted after analysis. Abandoned uploads are cleaned up on the student's next upload.
- Prompt injection: the material is wrapped in `<material>`, and both system prompts say it is untrusted and must never be followed. The output is JSON only and validated field by field. Nothing from the model is rendered as HTML.
- Limits: sets per day, uploads per day (2× sets) and regenerations per day, from the admin settings.

## Tests

`npx vitest run tests/question-creator`: 37 tests, no network.
- `logic.test.ts` covers validation of all 13 types (shuffle and answer-key integrity, rejections), editing, grading, JSON salvage, chunking, subtopic sharing, prompt size and the injection guard, credit maths, magic-byte checks, and local extraction of a text PDF, a scanned-page slice, DOCX and DOC.
- `migration.test.ts` (PGlite) covers idempotency, the private bucket, RLS isolation (students see only their own rows and cannot write; logs are admin-only), constraints, and `credit_deduct_units` (free, charged, duplicate, refund, insufficient balance, students blocked).

**Not tested end to end:** the live AI calls and the upload → analyse → generate loop against a real Supabase project, because migration 027 has not been applied. After deploying, run one smoke test with a photo, a scanned PDF and a DOCX.

## Known limitations

- Legacy `.doc` reading is best effort. If too little text is found, the student is asked to save the file as DOCX or PDF.
- Diagrams are described in text; they are not redrawn. Diagram-based questions are only offered when the analysis found diagrams.
- Numerical answers are checked by the model re-doing its working. There is no symbolic re-computation.
- Very long uploads are analysed up to about 72k characters, and the student is told when material was cut.
