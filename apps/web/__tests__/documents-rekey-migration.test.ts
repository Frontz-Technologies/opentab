import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { draftKeyFor } from "@/lib/documents";
import { seedOrg, seedExpense } from "./helpers/documents-fixtures";

// An expense made for an inbound record was keyed `doc:<record id>` or by the
// myDATA builder's hash of organisation, source and MARK. The migration gives
// both the key `draftKeyFor` makes now, so one format is read.

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

const folder = join(__dirname, "../../../packages/db/migrations");
const MARK = "MARK-400001234567";

async function runRekey(db: TestDb): Promise<void> {
  const file = readdirSync(folder).find((f) =>
    f.endsWith("_rekey_draft_expenses.sql"),
  )!;
  for (const chunk of readFileSync(join(folder, file), "utf8").split(
    "--> statement-breakpoint",
  )) {
    if (chunk.trim() !== "") await db.execute(sql.raw(chunk.trim()));
  }
}

let counter = 0;

async function seedKeyed(
  db: TestDb,
  orgId: string,
  key: string | null,
  over: Partial<typeof inboundDocuments.$inferInsert> = {},
) {
  counter += 1;
  const [row] = await db
    .insert(inboundDocuments)
    .values({
      orgId,
      countryCode: "GR",
      kind: "invoice",
      source: "mydata_received",
      externalRef: `rekey-${counter}`,
      direction: "purchase",
      amount: "124.00",
      ...over,
    })
    .returning();
  const expense = await seedExpense(db, orgId, { importIdempotencyKey: key });
  return { row, expenseId: expense.id };
}

function oldBuilderKey(orgId: string, source: string, mark: string): string {
  return createHash("sha256")
    .update(`${orgId}\nmydata\n${source}\n${mark}`)
    .digest("hex");
}

async function setKey(db: TestDb, expenseId: string, key: string) {
  await db
    .update(expenses)
    .set({ importIdempotencyKey: key })
    .where(eq(expenses.id, expenseId));
}

describe("the migration that rekeys expenses of inbound records", () => {
  let teardown: () => Promise<void>;
  let db: TestDb;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const keyOf = async (id: string) =>
    (await db.select().from(expenses).where(eq(expenses.id, id)))[0]
      .importIdempotencyKey;

  it("rewrites the doc key of a UID row", async () => {
    const org = await seedOrg(db, "rekey-uid");
    const { row, expenseId } = await seedKeyed(db, org, null, {
      sourceUid: "UID-1",
    });
    await setKey(db, expenseId, `doc:${row.id}`);

    await runRekey(db);

    expect(await keyOf(expenseId)).toBe(draftKeyFor(row));
  });

  it("keeps the key on the older expense of one UID and nulls the newer", async () => {
    const org = await seedOrg(db, "rekey-sibling");
    const older = await seedKeyed(db, org, null, { sourceUid: "UID-1" });
    const newer = await seedKeyed(db, org, null, { sourceUid: "UID-1" });
    await setKey(db, older.expenseId, `doc:${older.row.id}`);
    await setKey(db, newer.expenseId, `doc:${newer.row.id}`);
    await db
      .update(expenses)
      .set({ createdAt: new Date(Date.now() + 60_000) })
      .where(eq(expenses.id, newer.expenseId));

    await runRekey(db);

    expect(await keyOf(older.expenseId)).toBe(draftKeyFor(older.row));
    expect(await keyOf(newer.expenseId)).toBeNull();
  });

  it("leaves a doc key whose new key an expense already holds", async () => {
    const org = await seedOrg(db, "rekey-held-key");
    const held = await seedKeyed(db, org, null, { sourceUid: "UID-T" });
    const other = await seedKeyed(db, org, null, { sourceUid: "UID-T" });
    await setKey(db, held.expenseId, draftKeyFor(held.row));
    await setKey(db, other.expenseId, `doc:${other.row.id}`);

    await runRekey(db);

    expect(await keyOf(held.expenseId)).toBe(draftKeyFor(held.row));
    expect(await keyOf(other.expenseId)).toBe(`doc:${other.row.id}`);
  });

  it("rewrites the builder key of a row without a UID", async () => {
    const org = await seedOrg(db, "rekey-builder");
    const { row, expenseId } = await seedKeyed(db, org, null, {
      sourceUid: null,
      externalRef: MARK,
    });
    await setKey(db, expenseId, oldBuilderKey(org, "mydata_received", MARK));

    await runRekey(db);

    expect(await keyOf(expenseId)).toBe(draftKeyFor(row));
  });

  it("rewrites the builder key of a Greek MARK", async () => {
    const org = await seedOrg(db, "rekey-greek");
    const greek = "ΜΑΡΚ-400001234567";
    const { row, expenseId } = await seedKeyed(db, org, null, {
      sourceUid: null,
      externalRef: greek,
    });
    await setKey(db, expenseId, oldBuilderKey(org, "mydata_received", greek));

    await runRekey(db);

    expect(await keyOf(expenseId)).toBe(draftKeyFor(row));
  });

  it("nulls a doc key that has no row", async () => {
    const org = await seedOrg(db, "rekey-orphan");
    const { expenseId } = await seedKeyed(db, org, null);
    await setKey(db, expenseId, `doc:${randomUUID()}`);

    await runRekey(db);

    expect(await keyOf(expenseId)).toBeNull();
  });

  it("nulls a doc key that names another organisation's row", async () => {
    const orgA = await seedOrg(db, "rekey-cross-a");
    const orgB = await seedOrg(db, "rekey-cross-b");
    const { row } = await seedKeyed(db, orgB, null);
    const { expenseId } = await seedKeyed(db, orgA, null);
    await setKey(db, expenseId, `doc:${row.id}`);

    await runRekey(db);

    expect(await keyOf(expenseId)).toBeNull();
  });

  it("leaves typed and CSV-style keys alone", async () => {
    const org = await seedOrg(db, "rekey-untouched");
    const typed = await seedKeyed(db, org, "typed-1");
    const csv = await seedKeyed(db, org, null);
    const csvKey = createHash("sha256").update("csv-1").digest("hex");
    await setKey(db, csv.expenseId, csvKey);

    await runRekey(db);

    expect(await keyOf(typed.expenseId)).toBe("typed-1");
    expect(await keyOf(csv.expenseId)).toBe(csvKey);
  });

  it("gives two organisations with one MARK their own key", async () => {
    const orgA = await seedOrg(db, "rekey-two-a");
    const orgB = await seedOrg(db, "rekey-two-b");
    const a = await seedKeyed(db, orgA, null, { externalRef: MARK });
    const b = await seedKeyed(db, orgB, null, { externalRef: MARK });
    await setKey(db, a.expenseId, oldBuilderKey(orgA, "mydata_received", MARK));
    await setKey(db, b.expenseId, oldBuilderKey(orgB, "mydata_received", MARK));

    await runRekey(db);

    expect(await keyOf(a.expenseId)).toBe(draftKeyFor(a.row));
    expect(await keyOf(b.expenseId)).toBe(draftKeyFor(b.row));
  });

  it("keeps the older builder-key expense of two MARKs of one UID", async () => {
    const org = await seedOrg(db, "rekey-builder-uid");
    const older = await seedKeyed(db, org, null, {
      sourceUid: "UID-3",
      externalRef: "MARK-1",
    });
    const newer = await seedKeyed(db, org, null, {
      sourceUid: "UID-3",
      externalRef: "MARK-2",
    });
    await setKey(
      db,
      older.expenseId,
      oldBuilderKey(org, "mydata_received", "MARK-1"),
    );
    await setKey(
      db,
      newer.expenseId,
      oldBuilderKey(org, "mydata_received", "MARK-2"),
    );
    await db
      .update(expenses)
      .set({ createdAt: new Date(Date.now() + 60_000) })
      .where(eq(expenses.id, newer.expenseId));

    await runRekey(db);

    expect(await keyOf(older.expenseId)).toBe(draftKeyFor(older.row));
    expect(await keyOf(newer.expenseId)).toBeNull();
  });

  it("falls back to the reference when the UID is an empty string", async () => {
    const org = await seedOrg(db, "rekey-empty-uid");
    const { row, expenseId } = await seedKeyed(db, org, null, {
      sourceUid: "",
      externalRef: MARK,
    });
    await setKey(db, expenseId, `doc:${row.id}`);

    await runRekey(db);

    expect(await keyOf(expenseId)).toBe(draftKeyFor(row));
  });

  it("rewrites the doc key of a mailbox row", async () => {
    const org = await seedOrg(db, "rekey-mailbox");
    const { row, expenseId } = await seedKeyed(db, org, null, {
      source: "mailbox",
      externalRef: "mail-id-1",
    });
    await setKey(db, expenseId, `doc:${row.id}`);

    await runRekey(db);

    expect(await keyOf(expenseId)).toBe(draftKeyFor(row));
  });

  it("leaves the key of a row with neither a UID nor a reference", async () => {
    const org = await seedOrg(db, "rekey-no-identity");
    const { row, expenseId } = await seedKeyed(db, org, null, {
      sourceUid: null,
      externalRef: null,
    });
    await setKey(db, expenseId, `doc:${row.id}`);

    await runRekey(db);

    expect(await keyOf(expenseId)).toBe(`doc:${row.id}`);
  });

  it("keeps the key on the expense a row is matched to, not the older one", async () => {
    const org = await seedOrg(db, "rekey-matched-first");
    const older = await seedKeyed(db, org, null, { sourceUid: "UID-4" });
    const newer = await seedKeyed(db, org, null, { sourceUid: "UID-4" });
    await setKey(db, older.expenseId, `doc:${older.row.id}`);
    await setKey(db, newer.expenseId, `doc:${newer.row.id}`);
    await db
      .update(expenses)
      .set({ createdAt: new Date(Date.now() + 60_000) })
      .where(eq(expenses.id, newer.expenseId));
    await db
      .update(inboundDocuments)
      .set({
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedExpenseId: newer.expenseId,
      })
      .where(eq(inboundDocuments.id, newer.row.id));

    await runRekey(db);

    expect(await keyOf(newer.expenseId)).toBe(draftKeyFor(newer.row));
    expect(await keyOf(older.expenseId)).toBeNull();
  });

  it("changes nothing the second time", async () => {
    const org = await seedOrg(db, "rekey-twice");
    const uid = await seedKeyed(db, org, null, { sourceUid: "UID-2" });
    const mark = await seedKeyed(db, org, null, { externalRef: MARK });
    await setKey(db, uid.expenseId, `doc:${uid.row.id}`);
    await setKey(
      db,
      mark.expenseId,
      oldBuilderKey(org, "mydata_received", MARK),
    );

    await runRekey(db);
    const first = [await keyOf(uid.expenseId), await keyOf(mark.expenseId)];
    await runRekey(db);

    expect([await keyOf(uid.expenseId), await keyOf(mark.expenseId)]).toEqual(
      first,
    );
    expect(first).toEqual([draftKeyFor(uid.row), draftKeyFor(mark.row)]);
  });
});
