// Applies migration 027 on top of the credit wallet (021) in PGlite and
// checks RLS isolation, constraints, and the atomic per-unit charge +
// refund through the existing credit service.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ADMIN, ALICE, BOB, asUser, balanceOf, createDb, pgliteCreditDb, setPrice, signUp } from "../credits/helpers";
import { reverseUsage } from "@/lib/credits/refund";
import { scopedUsageKey } from "@/lib/credits/deduct";
import { PUBLIC_QUESTION_COLUMNS, PUBLIC_SESSION_COLUMNS } from "@/lib/question-creator/constants";

const MIGRATION = readFileSync(join(process.cwd(), "supabase/migrations/027_question_creator.sql"), "utf8");
const S_ALICE = "20000000-0000-0000-0000-00000000000a";
const S_BOB = "20000000-0000-0000-0000-00000000000b";
let db: PGlite;

async function deductUnits(uid: string, units: number, key: string) {
  const { rows } = await db.query<{ r: Record<string, unknown> }>(
    `select credit_deduct_units($1, 'question_creator', $2, $3, 'ref', '{}'::jsonb) as r`,
    [uid, units, scopedUsageKey(uid, "question_creator", key)]);
  return rows[0].r;
}

beforeAll(async () => {
  db = await createDb();
  await db.exec(`create schema if not exists storage;
    create table if not exists storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint);`);
  await signUp(db, ADMIN, "platform_admin");
  await signUp(db, ALICE);
  await signUp(db, BOB);
  await db.exec(MIGRATION);
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated;
    revoke insert, update, delete on qc_settings, qc_sessions, qc_questions, qc_generation_logs from authenticated;`);
  await db.exec(`
    insert into qc_sessions (id, user_id, title, status) values ('${S_ALICE}', '${ALICE}', 'Alice set', 'generated'), ('${S_BOB}', '${BOB}', 'Bob set', 'generated');
    insert into qc_questions (session_id, user_id, question_number, question_type, difficulty, question_text, correct_answer)
      values ('${S_ALICE}', '${ALICE}', 1, 'tf', 'easy', 'Sun is a star.', 'true'), ('${S_BOB}', '${BOB}', 1, 'tf', 'easy', 'Moon is a star.', 'false');
    insert into qc_generation_logs (session_id, user_id, kind, status) values ('${S_ALICE}', '${ALICE}', 'generate', 'success');
  `);
}, 60_000);

describe("migration 027", () => {
  it("is idempotent", async () => {
    await expect(db.exec(MIGRATION)).resolves.toBeDefined();
  });

  it("creates a private bucket and the default settings row", async () => {
    const { rows } = await db.query<{ public: boolean }>("select public from storage.buckets where id = 'question-creator'");
    expect(rows[0].public).toBe(false);
    const { rows: s } = await db.query<{ max_questions: number; enabled: boolean }>("select * from qc_settings");
    expect(s).toHaveLength(1);
    expect(s[0].max_questions).toBe(50);
  });

  it("students see only their own sessions and questions; admins see all", async () => {
    expect(await asUser(db, ALICE, "select title from qc_sessions")).toEqual([{ title: "Alice set" }]);
    expect((await asUser<{ question_text: string }>(db, ALICE, "select question_text from qc_questions")).map((r) => r.question_text)).toEqual(["Sun is a star."]);
    expect(await asUser(db, ADMIN, "select id from qc_sessions")).toHaveLength(2);
  });

  it("students can't write directly, even to their own rows", async () => {
    await expect(asUser(db, ALICE, `insert into qc_sessions (user_id) values ('${ALICE}')`)).rejects.toThrow();
    await expect(asUser(db, ALICE, `update qc_questions set correct_answer = '"x"'`)).rejects.toThrow();
    await expect(asUser(db, ALICE, `delete from qc_sessions where id = '${S_ALICE}'`)).rejects.toThrow();
  });

  it("generation logs are admin-only", async () => {
    expect(await asUser(db, ALICE, "select id from qc_generation_logs")).toEqual([]);
    expect(await asUser(db, ADMIN, "select id from qc_generation_logs")).toHaveLength(1);
  });

  it("enforces constraints", async () => {
    await expect(db.exec(`insert into qc_questions (session_id, user_id, question_number, question_type, difficulty, question_text, correct_answer)
      values ('${S_ALICE}', '${ALICE}', 2, 'essay', 'easy', 'Q', '1')`)).rejects.toThrow();
    await expect(db.exec(`update qc_settings set min_questions = 60, max_questions = 50`)).rejects.toThrow();
    await expect(db.exec(`update qc_sessions set class_level = 11 where id = '${S_ALICE}'`)).rejects.toThrow();
  });

  it("public column lists exist", async () => {
    await expect(db.query(`select ${PUBLIC_SESSION_COLUMNS} from qc_sessions`)).resolves.toBeDefined();
    await expect(db.query(`select ${PUBLIC_QUESTION_COLUMNS} from qc_questions`)).resolves.toBeDefined();
  });
});

describe("credit_deduct_units", () => {
  it("is free while the feature isn't priced", async () => {
    expect((await deductUnits(ALICE, 3, "free-1")).status).toBe("free");
  });

  it("charges units × price atomically, idempotently, and refunds through the existing reversal", async () => {
    await setPrice(db, "question_creator", 4, true);
    const before = await balanceOf(db, ALICE); // 25 welcome credits
    const r = await deductUnits(ALICE, 3, "gen-1");
    expect(r).toMatchObject({ ok: true, status: "charged", cost: 12 });
    expect(await balanceOf(db, ALICE)).toBe(before - 12);
    // Repeated click / retry with the same key: no second charge.
    expect(await deductUnits(ALICE, 3, "gen-1")).toMatchObject({ ok: true, status: "duplicate" });
    expect(await balanceOf(db, ALICE)).toBe(before - 12);
    // One ledger entry recording the units.
    const { rows } = await db.query<{ amount: number; metadata: { units: number } }>(
      "select amount, metadata from credit_transactions where user_id = $1 and feature_key = 'question_creator'", [ALICE]);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].amount)).toBe(-12);
    expect(rows[0].metadata.units).toBe(3);
    // Failed / partial generation → refund via the existing mechanism.
    const refund = await reverseUsage(pgliteCreditDb(db), { userId: ALICE, usageTransactionId: String(r.transaction_id), reason: "test" });
    expect(refund.ok).toBe(true);
    expect(await balanceOf(db, ALICE)).toBe(before);
  });

  it("rejects insufficient balance without changing it, and bad unit counts", async () => {
    const before = await balanceOf(db, BOB);
    expect(await deductUnits(BOB, 50, "big")).toMatchObject({ ok: false, error: "INSUFFICIENT_CREDITS", cost: 200 });
    expect(await balanceOf(db, BOB)).toBe(before);
    expect(await deductUnits(BOB, 0, "zero")).toMatchObject({ ok: false, error: "INVALID_UNITS" });
  });

  it("is not callable by students", async () => {
    await expect(asUser(db, ALICE, `select credit_deduct_units('${ALICE}', 'question_creator', 1, 'x:y:zzzzzzzz')`)).rejects.toThrow();
  });
});
