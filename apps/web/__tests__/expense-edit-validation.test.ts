import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import {
  hasFieldErrors,
  validateExpenseEdit,
} from "@/app/(app)/expenses/[id]/edit/validate-expense-edit";
import type { LineItem } from "@/components/invoicing/line-items-builder";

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

import { hasOpenAmountMismatch } from "@/lib/documents";

const item = (over: Partial<LineItem> = {}): LineItem => ({
  id: "i",
  productId: "",
  sortOrder: 0,
  name: "Paper",
  description: "",
  quantity: "1",
  unitPrice: "10.00",
  unit: "",
  taxCategory: "",
  taxRate: "24.00",
  taxAmount: "2.40",
  lineTotal: "12.40",
  ...over,
});

describe("validateExpenseEdit", () => {
  it("names a blank date, line name and price", () => {
    const errors = validateExpenseEdit(
      {
        expenseDate: "",
        items: [item(), item({ name: " ", unitPrice: "" })],
      },
      true,
    );
    expect(errors.expenseDate).toBe(true);
    expect(errors.lines).toEqual([
      {},
      { name: "lineNameRequired", unitPrice: "linePriceRequired" },
    ]);
    expect(hasFieldErrors(errors)).toBe(true);
  });

  it("names a blank quantity and VAT rate", () => {
    const errors = validateExpenseEdit(
      {
        expenseDate: "2026-03-10",
        items: [item({ quantity: "", taxRate: "" })],
      },
      true,
    );
    expect(errors.lines).toEqual([
      { quantity: "lineQuantityRequired", taxRate: "lineTaxRateRequired" },
    ]);
  });

  it("accepts a filled form and ignores lines when amounts are kept", () => {
    const filled = { expenseDate: "2026-03-10", items: [item()] };
    expect(hasFieldErrors(validateExpenseEdit(filled, true))).toBe(false);
    const blank = { expenseDate: "2026-03-10", items: [item({ name: "" })] };
    expect(hasFieldErrors(validateExpenseEdit(blank, false))).toBe(false);
  });
});

describe("hasOpenAmountMismatch", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "mm-a");
    otherOrgId = await seedOrg(ctx.db, "mm-b");
  });
  afterAll(async () => teardown());

  const flag = (
    expenseId: string,
    over: { orgId?: string; kind?: string; status?: string } = {},
  ) =>
    dbHolder.current.insert(documentFlags).values({
      orgId: over.orgId ?? orgId,
      kind: over.kind ?? DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      status: over.status ?? DOCUMENT_FLAG_STATUS.OPEN,
      expenseId,
    });

  it("is true only for an open amount flag of this org and expense", async () => {
    const open = await seedExpense(dbHolder.current, orgId);
    const closed = await seedExpense(dbHolder.current, orgId);
    const otherKind = await seedExpense(dbHolder.current, orgId);
    const none = await seedExpense(dbHolder.current, orgId);
    await flag(open.id);
    await flag(closed.id, { status: DOCUMENT_FLAG_STATUS.RESOLVED });
    await flag(otherKind.id, { kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE });

    expect(await hasOpenAmountMismatch(orgId, open.id)).toBe(true);
    expect(await hasOpenAmountMismatch(orgId, closed.id)).toBe(false);
    expect(await hasOpenAmountMismatch(orgId, otherKind.id)).toBe(false);
    expect(await hasOpenAmountMismatch(orgId, none.id)).toBe(false);
    expect(await hasOpenAmountMismatch(otherOrgId, open.id)).toBe(false);
    expect(await hasOpenAmountMismatch(orgId, "not-a-uuid")).toBe(false);
  });
});
