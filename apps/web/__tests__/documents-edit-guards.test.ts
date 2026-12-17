import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  expenseCategories,
  expenseGroups,
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

// Amounts that come from a source are not edited in the app: the gross total
// and currency of a source-linked expense, and every value of an external
// invoice. The VAT split of a drafted expense stays editable.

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
import { updateInvoice } from "@/app/(app)/invoices/actions";

describe("edit guards for source amounts", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "edit-guard");
    await ctx.db
      .insert(expenseGroups)
      .values({ code: "other", nameEn: "Other" })
      .onConflictDoNothing();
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

  it("refuses to edit an external invoice", async () => {
    const [contact] = await dbHolder.current
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    const [invoice] = await dbHolder.current
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        contactName: "Client",
        status: INVOICE_STATUS.DRAFT,
        issueDate: "2026-03-10",
        origin: "external",
        total: "100.00",
      })
      .returning();
    const fd = new FormData();
    fd.set("contactId", contact.id);
    fd.set("issueDate", "2026-03-11");
    fd.set("contactName", "Changed");
    fd.set("currencyCode", "EUR");
    fd.set(
      "items",
      JSON.stringify([
        {
          sortOrder: 0,
          name: "Item",
          quantity: "1",
          unitPrice: "1.00",
          taxRate: "0.00",
        },
      ]),
    );
    const result = await updateInvoice(invoice.id, fd);
    expect(result).toEqual({
      success: false,
      error: { _: ["external_invoice"] },
    });
    const [row] = await dbHolder.current
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoice.id));
    expect(row.contactName).toBe("Client");
    expect(row.total).toBe("100.00");
  });
});
