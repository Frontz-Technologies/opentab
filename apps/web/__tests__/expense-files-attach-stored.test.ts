import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseAttachments } from "@opentab/db/schema";
import { seedExpense, seedOrg, storedRow } from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import {
  attachStoredFile,
  MAX_EXPENSE_FILES,
} from "@/lib/expenses/expense-files";

const hashOf = (tag: string) =>
  createHash("sha256").update(`bytes ${tag}`).digest("hex");
const rowOf = (orgId: string, tag: string) => ({
  filePath: `${orgId}/expenses/${tag}.pdf`,
  fileName: `${tag}.pdf`,
  mimeType: "application/pdf",
  fileSize: 10,
  fileHash: hashOf(tag),
});

describe("attachStoredFile", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;
  const filesOf = (expenseId: string) =>
    db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expenseId));
  const newOrg = () => seedOrg(db(), `attach-${(n += 1)}-${randomUUID()}`);

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  it("keeps one row when the same bytes are attached to the same expense twice", async () => {
    const org = await newOrg();
    const e = await seedExpense(db(), org);
    expect(await attachStoredFile(org, e.id, rowOf(org, "a"))).toEqual({
      kind: "added",
    });
    expect(await attachStoredFile(org, e.id, rowOf(org, "a"))).toEqual({
      kind: "already",
    });
    expect(await filesOf(e.id)).toHaveLength(1);
  });

  it("refuses bytes another expense holds and names it", async () => {
    const org = await newOrg();
    const holder = await seedExpense(db(), org);
    const other = await seedExpense(db(), org);
    await attachStoredFile(org, holder.id, rowOf(org, "b"));
    expect(await attachStoredFile(org, other.id, rowOf(org, "b"))).toEqual({
      kind: "refused",
      expenseId: holder.id,
    });
    expect(await filesOf(other.id)).toHaveLength(0);
  });

  it("refuses bytes of a record linked elsewhere, with no id, and allows a record linked here", async () => {
    const org = await newOrg();
    const e = await seedExpense(db(), org);
    const elsewhere = await seedExpense(db(), org);
    const stored = (tag: string) => ({
      filePath: `${org}/sources/${tag}.pdf`,
      fileName: `${tag}.pdf`,
      mimeType: "application/pdf",
      fileSize: 10,
      contentSha256: hashOf(tag),
    });
    const linkedElsewhere = await storedRow(db(), org, stored("c"));
    const linkedHere = await storedRow(db(), org, stored("d"));
    const { inboundDocuments } = await import("@opentab/db/schema");
    await db()
      .update(inboundDocuments)
      .set({ matchedExpenseId: elsewhere.id })
      .where(eq(inboundDocuments.id, linkedElsewhere.id));
    await db()
      .update(inboundDocuments)
      .set({ matchedExpenseId: e.id })
      .where(eq(inboundDocuments.id, linkedHere.id));
    expect(await attachStoredFile(org, e.id, rowOf(org, "c"))).toEqual({
      kind: "refused",
    });
    expect(await attachStoredFile(org, e.id, rowOf(org, "d"))).toEqual({
      kind: "added",
    });
  });

  it("refuses a file past the most an expense can hold", async () => {
    const org = await newOrg();
    const e = await seedExpense(db(), org);
    for (let i = 0; i < MAX_EXPENSE_FILES; i++) {
      await attachStoredFile(org, e.id, rowOf(org, `full-${i}`));
    }
    expect(await attachStoredFile(org, e.id, rowOf(org, "full-x"))).toEqual({
      kind: "refused",
    });
    expect(await filesOf(e.id)).toHaveLength(MAX_EXPENSE_FILES);
  });

  it("does not attach to an expense of another organisation", async () => {
    const orgA = await newOrg();
    const orgB = await newOrg();
    const e = await seedExpense(db(), orgA);
    expect(await attachStoredFile(orgB, e.id, rowOf(orgB, "z"))).toEqual({
      kind: "refused",
    });
    expect(await filesOf(e.id)).toHaveLength(0);
  });
});
