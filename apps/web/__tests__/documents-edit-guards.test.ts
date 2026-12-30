import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  expenseCategories,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

// Guards: source-linked amounts (gross total, currency) are not editable; a drafted expense's VAT split stays editable.

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({ recordActivity: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { updateExpense } from "@/app/(app)/expenses/actions";

describe("edit guards for source amounts", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "edit-guard");
    const [category] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "G-CAT", name: "Cat" })
      .returning();
    categoryId = category.id;
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: { id: orgId, defaultCurrency: "EUR", countryCode: "GR" },
    });
  });
  afterAll(async () => teardown());

  const expenseForm = (unitPrice: string, taxRate: string) => {
    const fd = new FormData();
    fd.set("categoryId", categoryId);
    fd.set("expenseDate", "2026-03-10");
    fd.set("currencyCode", "EUR");
    fd.set("usesInclusiveTax", "true");
    fd.set(
      "items",
      JSON.stringify([
        { sortOrder: 0, name: "Item", quantity: "1", unitPrice, taxRate },
      ]),
    );
    return fd;
  };

  async function linkedExpense() {
    const expense = await seedExpense(dbHolder.current, orgId, {
      total: "124.00",
      source: "mydata",
    });
    await dbHolder.current.insert(inboundDocuments).values({
      direction: "purchase",
      orgId,
      countryCode: "GR",
      kind: "invoice",
      source: "mydata_received",
      externalRef: `G-${expense.id}`,
      amount: "124.00",
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: expense.id,
    });
    return expense;
  }

  it("refuses a new total on a source-linked expense", async () => {
    const expense = await linkedExpense();
    const result = await updateExpense(
      expense.id,
      expenseForm("200.00", "24.00"),
    );
    expect(result).toEqual({ success: false, error: { _: ["amountLocked"] } });
    const [row] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, expense.id));
    expect(row.total).toBe("124.00");
  });

  it("still lets the VAT rate of a source-linked expense be fixed", async () => {
    const expense = await linkedExpense();
    const result = await updateExpense(
      expense.id,
      expenseForm("124.00", "24.00"),
    );
    expect(result).toEqual({ success: true });
  });

  it("lets an expense with no source link change its total", async () => {
    const expense = await seedExpense(dbHolder.current, orgId);
    const result = await updateExpense(
      expense.id,
      expenseForm("200.00", "24.00"),
    );
    expect(result).toEqual({ success: true });
  });
});
