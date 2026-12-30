import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { createTestDb } from "@opentab/db/test-utils";
import { and, eq } from "drizzle-orm";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  creditNotes,
  creditNoteItems,
  expenses,
  expenseCategories,
} from "@opentab/db/schema";

// Commit regressions: the same invoice or credit-note file imported twice,
// and the category and exchange rate of imported expenses.

const { dbHolder, getSessionMock, fakeFileBuffer } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  fakeFileBuffer: { current: Buffer.from("") },
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));
// 1 USD = 0.92 EUR; a rate for anything else is "not available".
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async (_date: Date, from: string) => {
    if (from === "USD") return { rate: 0.92 };
    throw new Error("no rate");
  }),
}));

import { commitImport } from "../../app/(app)/import/[entity]/actions";

function rowsToCsv(rows: Record<string, string>[]): string {
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(",")];
  for (const row of rows) lines.push(headers.map((h) => row[h]).join(","));
  return lines.join("\n");
}

async function commit(
  entityKey: string,
  rows: Record<string, string>[],
  autoCreateToggles: Record<string, boolean> = {},
) {
  fakeFileBuffer.current = Buffer.from(rowsToCsv(rows));
  const mapping = Object.fromEntries(
    Object.keys(rows[0]).map((h) => [h, h]),
  ) as Record<string, string>;
  return commitImport({
    entityKey,
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping,
    skippedByUser: [],
    autoCreateToggles,
  });
}

describe("commitImport: re-import, category and exchange rate", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Test", slug: "t-import-reimport", countryCode: "GR" })
      .returning();
    orgId = org.id;
    await ctx.db.insert(contacts).values({ orgId, displayName: "Acme Co" });
    const [category] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "TRAVEL", name: "Travel" })
      .returning();
    categoryId = category.id;

    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  });
  afterAll(async () => teardown());

  const lineRows = (extra: Record<string, string>) =>
    [
      { itemName: "Hours", unitPrice: "100.00" },
      { itemName: "Setup", unitPrice: "25.00" },
    ].map((l) => ({
      issueDate: "2026-04-25",
      contactName: "Acme Co",
      total: "155.00",
      quantity: "1",
      taxRate: "24",
      ...extra,
      ...l,
    }));

  it("importing the same invoice file twice keeps two lines and the same VAT", async () => {
    const rows = lineRows({ invoiceNumber: "INV-R1" });
    await commit("invoices", rows);
    await commit("invoices", rows);

    const [header] = await dbHolder.current
      .select()
      .from(invoices)
      .where(eq(invoices.invoiceNumber, "INV-R1"));
    const items = await dbHolder.current
      .select()
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, header.id));
    expect(items).toHaveLength(2);
    expect(header.taxAmount).toBe("30.00");
    expect(header.subtotal).toBe("125.00");
  });

  it("skips an invoice whose number is already on a typed invoice instead of refusing it", async () => {
    const [contact] = await dbHolder.current
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgId));
    await dbHolder.current.insert(invoices).values({
      orgId,
      contactId: contact.id,
      contactName: "Acme Co",
      invoiceNumber: "TYPED-1",
      issueDate: "2026-04-25",
    });

    const result = await commit(
      "invoices",
      lineRows({ invoiceNumber: "TYPED-1" }),
    );

    expect(result).toMatchObject({ created: 0, failed: 0 });
    expect((result as { skippedDup: number }).skippedDup).toBeGreaterThan(0);
  });

  it("skips a credit note whose number is already on a typed credit note instead of refusing it", async () => {
    const [contact] = await dbHolder.current
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgId));
    await dbHolder.current.insert(creditNotes).values({
      orgId,
      contactId: contact.id,
      contactName: "Acme Co",
      creditNoteNumber: "TYPED-CN-1",
      reason: "return",
      issueDate: "2026-04-25",
    });

    const result = await commit(
      "credit-notes",
      lineRows({ creditNoteNumber: "TYPED-CN-1", reason: "return" }),
    );

    expect(result).toMatchObject({ created: 0, failed: 0 });
    expect((result as { skippedDup: number }).skippedDup).toBeGreaterThan(0);
  });

  it("importing the same credit-note file twice keeps two lines and the same VAT", async () => {
    const rows = lineRows({ creditNoteNumber: "CN-R1", reason: "return" });
    await commit("credit-notes", rows);
    await commit("credit-notes", rows);

    const [header] = await dbHolder.current
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.creditNoteNumber, "CN-R1"));
    const items = await dbHolder.current
      .select()
      .from(creditNoteItems)
      .where(eq(creditNoteItems.creditNoteId, header.id));
    expect(items).toHaveLength(2);
    expect(header.taxAmount).toBe("30.00");
  });

  const expenseRow = (extra: Record<string, string>) => ({
    expenseDate: "2026-04-25",
    total: "100.00",
    ...extra,
  });
  const expenseByNumber = async (n: string) =>
    (
      await dbHolder.current
        .select()
        .from(expenses)
        .where(
          and(eq(expenses.orgId, orgId), eq(expenses.supplierInvoiceNumber, n)),
        )
    )[0];

  it("stores the CSV number as the supplier's invoice number and generates ours", async () => {
    await commit("expenses", [
      expenseRow({ supplierInvoiceNumber: "SUP-77", supplierName: "Acme" }),
    ]);
    const row = await expenseByNumber("SUP-77");
    expect(row.supplierInvoiceNumber).toBe("SUP-77");
    expect(row.expenseNumber).toMatch(/^EXP-\d{4}$/);
  });

  it("numbers imported expenses from the organisation's sequence", async () => {
    await commit("expenses", [
      expenseRow({ supplierInvoiceNumber: "SEQ-1" }),
      expenseRow({ supplierInvoiceNumber: "SEQ-2" }),
    ]);
    const a = (await expenseByNumber("SEQ-1")).expenseNumber;
    const b = (await expenseByNumber("SEQ-2")).expenseNumber;
    expect(a).toMatch(/^EXP-\d{4}$/);
    expect(Number(b.slice(4))).toBe(Number(a.slice(4)) + 1);
  });

  it("keeps the category column, by code or by name", async () => {
    await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-CAT-1",
        categoryCode: "travel",
        categoryName: "",
      }),
      expenseRow({
        supplierInvoiceNumber: "X-CAT-2",
        categoryCode: "",
        categoryName: "Travel",
      }),
      expenseRow({
        supplierInvoiceNumber: "X-CAT-3",
        categoryCode: "",
        categoryName: "Nowhere",
      }),
    ]);
    expect((await expenseByNumber("X-CAT-1")).categoryId).toBe(categoryId);
    expect((await expenseByNumber("X-CAT-2")).categoryId).toBe(categoryId);
    expect((await expenseByNumber("X-CAT-3")).categoryId).toBeNull();
  });

  it("stores the exchange rate of a foreign-currency expense", async () => {
    await commit("expenses", [
      expenseRow({ supplierInvoiceNumber: "X-FX-1", currencyCode: "USD" }),
      expenseRow({ supplierInvoiceNumber: "X-FX-2", currencyCode: "EUR" }),
    ]);
    expect((await expenseByNumber("X-FX-1")).exchangeRate).toBe("0.920000");
    expect((await expenseByNumber("X-FX-2")).exchangeRate).toBe("1.000000");
  });

  it("blocks a row whose currency has no rate instead of storing rate 1", async () => {
    const result = await commit("expenses", [
      expenseRow({ supplierInvoiceNumber: "X-FX-3", currencyCode: "XYZ" }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(await expenseByNumber("X-FX-3")).toBeUndefined();
  });

  it("keeps the whole row in the error file when its rate is missing", async () => {
    const result = await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-FX-4",
        currencyCode: "XYZ",
        taxAmount: "24.00",
        supplierName: "Supplier SA",
      }),
    ]);
    expect(result).toMatchObject({ failed: 1 });
    const csv = (result as { errorCsv: string }).errorCsv;
    expect(csv).toContain("24.00");
    expect(csv).toContain("Supplier SA");
  });

  it("saves net = total - tax when the file has no net column", async () => {
    const result = await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-NET-1",
        total: "124",
        taxAmount: "24",
      }),
      expenseRow({
        supplierInvoiceNumber: "X-NET-2",
        total: "50.00",
        taxAmount: "",
      }),
      expenseRow({
        supplierInvoiceNumber: "X-NET-4",
        total: "24",
        taxAmount: "124",
      }),
    ]);
    expect(result).toMatchObject({ created: 2, failed: 1 });
    // A second file, because `commit` takes its columns from the first row
    // and this row needs a net column.
    await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-NET-3",
        total: "124",
        taxAmount: "24",
        subtotal: "99.00",
      }),
    ]);
    expect(await expenseByNumber("X-NET-1")).toMatchObject({
      subtotal: "100.00",
      taxAmount: "24.00",
      total: "124.00",
    });
    expect(await expenseByNumber("X-NET-2")).toMatchObject({
      subtotal: "50.00",
      taxAmount: "0.00",
    });
    expect((await expenseByNumber("X-NET-3")).subtotal).toBe("99.00");
    expect(await expenseByNumber("X-NET-4")).toBeUndefined();
  });

  it("uses the organisation's currency and seeded categories for a new org", async () => {
    const [usdOrg] = await dbHolder.current
      .insert(organisations)
      .values({
        name: "Usd",
        slug: "t-import-usd",
        countryCode: "GR",
        defaultCurrency: "USD",
      })
      .returning();
    getSessionMock.mockResolvedValue({
      org: { id: usdOrg.id },
      user: { id: "user-2" },
      role: "owner",
    });
    await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-USD-1",
        categoryCode: "gr_travel",
      }),
    ]);
    const [row] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, usdOrg.id));
    expect(row.currencyCode).toBe("USD");
    expect(row.exchangeRate).toBe("1.000000");
    expect(row.categoryId).not.toBeNull();
  });
});
