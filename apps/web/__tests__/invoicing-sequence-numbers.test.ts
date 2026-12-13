import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { eq, and } from "drizzle-orm";
import { organisations, invoiceSequences } from "@opentab/db/schema";
import { nextSequenceNumbers } from "../lib/invoicing/sequence-numbers";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];

describe("nextSequenceNumbers", () => {
  let db: Db;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });

  afterAll(async () => teardown());

  async function makeOrg(slug: string) {
    const [org] = await db
      .insert(organisations)
      .values({ name: "A", slug, countryCode: "GR" })
      .returning();
    return org;
  }

  async function seqRows(orgId: string, type: string) {
    return db
      .select()
      .from(invoiceSequences)
      .where(
        and(eq(invoiceSequences.orgId, orgId), eq(invoiceSequences.type, type)),
      );
  }

  it("returns [] for count < 1 and creates no row", async () => {
    const org = await makeOrg("seq-zero");
    expect(await nextSequenceNumbers(db, org.id, "invoice", 0)).toEqual([]);
    expect(await seqRows(org.id, "invoice")).toHaveLength(0);
  });

  it("creates the row on first call and advances nextNumber", async () => {
    const org = await makeOrg("seq-count-1");
    expect(await nextSequenceNumbers(db, org.id, "expense", 1)).toEqual([
      "EXP-0001",
    ]);
    const [row] = await seqRows(org.id, "expense");
    expect(row.nextNumber).toBe(2);
  });

  it("returns consecutive numbers across calls", async () => {
    const org = await makeOrg("seq-consecutive");
    expect(await nextSequenceNumbers(db, org.id, "expense", 3)).toEqual([
      "EXP-0001",
      "EXP-0002",
      "EXP-0003",
    ]);
    expect(await nextSequenceNumbers(db, org.id, "expense", 2)).toEqual([
      "EXP-0004",
      "EXP-0005",
    ]);
  });

  it("uses the default prefix per type", async () => {
    const org = await makeOrg("seq-prefixes");
    expect(await nextSequenceNumbers(db, org.id, "invoice", 1)).toEqual([
      "INV-0001",
    ]);
    expect(await nextSequenceNumbers(db, org.id, "credit_note", 1)).toEqual([
      "CN-0001",
    ]);
    expect(await nextSequenceNumbers(db, org.id, "quote", 1)).toEqual([
      "QTE-0001",
    ]);
    expect(await nextSequenceNumbers(db, org.id, "expense", 1)).toEqual([
      "EXP-0001",
    ]);
  });

  it("honours the organisation's own pattern", async () => {
    const org = await makeOrg("seq-pattern");
    await db.insert(invoiceSequences).values({
      orgId: org.id,
      type: "invoice",
      prefix: "INV-",
      pattern: "{prefix}{counter:3}",
    });
    expect(await nextSequenceNumbers(db, org.id, "invoice", 2)).toEqual([
      "INV-001",
      "INV-002",
    ]);
  });

  it("honours includeYear and digitCount", async () => {
    const org = await makeOrg("seq-year");
    await db.insert(invoiceSequences).values({
      orgId: org.id,
      type: "expense",
      prefix: "EXP-",
      includeYear: true,
      digitCount: 3,
    });
    const year = new Date().getFullYear();
    expect(await nextSequenceNumbers(db, org.id, "expense", 1)).toEqual([
      `EXP-${year}-001`,
    ]);
  });

  it("keeps sequences isolated per organisation", async () => {
    const orgA = await makeOrg("seq-iso-a");
    const orgB = await makeOrg("seq-iso-b");
    await nextSequenceNumbers(db, orgA.id, "expense", 3);
    expect(await nextSequenceNumbers(db, orgB.id, "expense", 1)).toEqual([
      "EXP-0001",
    ]);
    const [rowA] = await seqRows(orgA.id, "expense");
    expect(rowA.nextNumber).toBe(4);
  });

  it("gives numbers back when the transaction rolls back", async () => {
    const org = await makeOrg("seq-rollback");
    await db
      .transaction(async (tx) => {
        await nextSequenceNumbers(tx, org.id, "expense", 2);
        tx.rollback();
      })
      .catch(() => {});
    expect(await nextSequenceNumbers(db, org.id, "expense", 1)).toEqual([
      "EXP-0001",
    ]);
  });
});
