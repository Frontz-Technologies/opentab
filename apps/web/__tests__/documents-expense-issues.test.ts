import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseCategories } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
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

import { countExpenseIssues, listExceptions } from "./helpers/inbox-readers";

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
    // Another organisation's bill, with every fix open, never counts here.
    const other = await seedOrg(ctx.db, "issues-bills-other", "GR");
    await seedBill(ctx.db, other, { ...noVat, categoryId: null });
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
