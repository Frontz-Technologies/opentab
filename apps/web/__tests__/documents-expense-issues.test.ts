import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseAttachments, expenseCategories } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import { seedBill, type TypedPurchase } from "./helpers/purchase-view";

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

import { and, eq } from "drizzle-orm";
import { contacts, expenses } from "@opentab/db/schema";
import {
  confirmNoVat,
  countExpenseIssues,
  expenseIssueCondition,
  listExceptions,
  listExpenseIssueKinds,
  type ExpenseIssueFilter,
} from "@/lib/documents";

describe("expense issues", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let categoryId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "issues-a", "GR");
    otherOrgId = await seedOrg(ctx.db, "issues-b", "GR");
    const [cat] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", name: "Other", code: "other" })
      .returning();
    categoryId = cat.id;
  });

  afterAll(async () => {
    await teardown();
  });

  async function addFile(expenseId: string, org = orgId) {
    n += 1;
    await dbHolder.current.insert(expenseAttachments).values({
      expenseId,
      filePath: `${org}/expenses/${expenseId}.pdf`,
      fileName: "r.pdf",
      mimeType: "application/pdf",
      fileSize: 1,
      fileHash: `h${n}`,
    });
  }

  async function expense(
    overrides: {
      categoryId?: string | null;
      taxRate?: string;
      contactId?: string;
    } = {},
    org = orgId,
  ) {
    n += 1;
    return seedExpense(dbHolder.current, org, {
      categoryId,
      supplierInvoiceNumber: `C${n}`,
      ...overrides,
    });
  }

  /** Ids of one org's expenses that match a filter, taken from SQL. */
  async function idsFor(org: string, filter: ExpenseIssueFilter) {
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.orgId, org), expenseIssueCondition(org, filter)));
    return rows.map((r) => r.id);
  }
  async function idsByIssue(org: string) {
    const [receipt, category, vat] = await Promise.all([
      idsFor(org, "receipt"),
      idsFor(org, "category"),
      idsFor(org, "vat"),
    ]);
    return { receipt, category, vat };
  }

  const once = (ids: string[], id: string) =>
    ids.filter((x) => x === id).length;

  it("a complete expense is in none of the lists", async () => {
    const e = await expense();
    await addFile(e.id);
    const issues = await idsByIssue(orgId);
    expect(issues.receipt).not.toContain(e.id);
    expect(issues.category).not.toContain(e.id);
    expect(issues.vat).not.toContain(e.id);
  });

  it("an expense with three issues is in each list exactly once", async () => {
    const e = await expense({ categoryId: null, taxRate: "0.00" });
    const issues = await idsByIssue(orgId);
    expect(once(issues.receipt, e.id)).toBe(1);
    expect(once(issues.category, e.id)).toBe(1);
    expect(once(issues.vat, e.id)).toBe(1);
  });

  it("a missing receipt is listed until a file is added", async () => {
    const e = await expense();
    let issues = await idsByIssue(orgId);
    expect(issues.receipt).toContain(e.id);
    expect(issues.category).not.toContain(e.id);
    expect(issues.vat).not.toContain(e.id);

    await addFile(e.id);
    issues = await idsByIssue(orgId);
    expect(issues.receipt).not.toContain(e.id);
  });

  it("confirming no VAT removes the expense from the VAT list", async () => {
    const e = await expense({ taxRate: "0.00" });
    await addFile(e.id);
    expect((await idsByIssue(orgId)).vat).toContain(e.id);

    await confirmNoVat(orgId, e.id);
    expect((await idsByIssue(orgId)).vat).not.toContain(e.id);
  });

  it("never lists an expense of another organisation", async () => {
    const theirs = await expense(
      { categoryId: null, taxRate: "0.00" },
      otherOrgId,
    );
    const mine = await idsByIssue(orgId);
    expect(mine.receipt).not.toContain(theirs.id);
    expect(mine.category).not.toContain(theirs.id);
    expect(mine.vat).not.toContain(theirs.id);

    const theirIssues = await idsByIssue(otherOrgId);
    expect(theirIssues.receipt).toContain(theirs.id);
    expect(theirIssues.category).toContain(theirs.id);
    expect(theirIssues.vat).toContain(theirs.id);
  });

  it("lists which fixes a page of expenses needs, scoped to the org", async () => {
    const e = await expense({ categoryId: null });
    const theirs = await expense({ categoryId: null }, otherOrgId);
    const kinds = await listExpenseIssueKinds(orgId, [e.id, theirs.id]);
    expect(kinds[e.id]).toEqual(["receipt", "category"]);
    expect(kinds[theirs.id]).toBeUndefined();
    expect(await listExpenseIssueKinds(orgId, [])).toEqual({});
  });

  it("the VAT filter skips a foreign supplier, keeps a domestic or unknown one", async () => {
    const [foreign, domestic, unknown] = await dbHolder.current
      .insert(contacts)
      .values([
        { orgId, displayName: "Foreign", countryCode: "DE" },
        { orgId, displayName: "Local", countryCode: "gr" },
        { orgId, displayName: "Unknown" },
      ])
      .returning();
    const f = await expense({ taxRate: "0.00", contactId: foreign.id });
    const d = await expense({ taxRate: "0.00", contactId: domestic.id });
    const u = await expense({ taxRate: "0.00", contactId: unknown.id });
    const vat = await idsFor(orgId, "vat");
    expect(vat).not.toContain(f.id);
    expect(vat).toContain(d.id);
    expect(vat).toContain(u.id);
  });
});

/** The to-dos deal in bills: their counts and rows come from the same rules. */
describe("purchase issues", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "issues-bills", "GR");
    const [cat] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", name: "Other", code: "other" })
      .returning();
    categoryId = cat.id;
    const make = async (over: TypedPurchase) =>
      seedBill(ctx.db, orgId, {
        categoryId,
        supplierInvoiceNumber: `P${(n += 1)}`,
        ...over,
      });
    const noVat = { taxAmount: "0.00", taxRate: "0.00" };
    await make({ ...noVat, counterpartyCountry: "DE" });
    await make({ ...noVat, counterpartyCountry: "gr" });
    await make({ ...noVat, counterpartyCountry: "" });
    await make(noVat);
    await make({ categoryId: null });
    await make({});
  });
  afterAll(async () => teardown());

  it("counts each fix and counts a bill once under any", async () => {
    // Six bills without a file; one without a category; VAT: domestic or
    // unknown country only.
    expect(await countExpenseIssues(orgId)).toEqual({
      receipt: 6,
      category: 1,
      vat: 3,
      any: 6,
    });
  });

  it("the counts agree with the to-do list", async () => {
    const rows = await listExceptions(orgId);
    const of = (kind: string) => rows.filter((r) => r.kind === kind).length;
    expect({
      receipt: of("expense_missing_receipt"),
      category: of("expense_missing_category"),
      vat: of("expense_missing_vat"),
    }).toEqual({ receipt: 6, category: 1, vat: 3 });
  });
});
