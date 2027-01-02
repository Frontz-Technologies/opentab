import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { and, eq } from "drizzle-orm";
import {
  documentLineTaxes,
  organisations,
  contacts,
  expenseCategories,
  payments,
  documents,
  documentLines,
} from "@opentab/db/schema";
import { insertCreditNotes, insertInvoices } from "../helpers/sale-rows";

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

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFile: async () => fakeFileBuffer.current,
  deleteStoredFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));
// 1 USD = 0.92 EUR; a rate for anything else is "not available".
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  getFxRateWithFallback: vi.fn(async (_date: Date, from: string) => {
    if (from === "USD") return { rate: 0.92 };
    throw new Error("no rate");
  }),
}));

import { applyTransition } from "@/lib/books";
import { commitImport, signIn } from "../helpers/import-run";

function rowsToCsv(rows: Record<string, string>[]): string {
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(",")];
  for (const row of rows) lines.push(headers.map((h) => row[h]).join(","));
  return lines.join("\n");
}

async function commit(
  entityKey: string,
  rows: Record<string, string>[],
  autoCreateToggles: { contact?: boolean } = {},
) {
  fakeFileBuffer.current = Buffer.from(rowsToCsv(rows));
  const mapping = Object.fromEntries(
    Object.keys(rows[0]).map((h) => [h, h]),
  ) as Record<string, string>;
  return commitImport({
    entityKey,
    mapping,
    createContacts: autoCreateToggles.contact !== false,
  });
}

describe("import: re-import, category and exchange rate", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values(
        testOrg({ name: "Test", slug: "t-import-reimport", countryCode: "GR" }),
      )
      .returning();
    orgId = org.id;
    await ctx.db.insert(contacts).values({ orgId, displayName: "Acme Co" });
    const [category] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "TRAVEL", name: "Travel" })
      .returning();
    categoryId = category.id;

    await signIn(ctx.db, getSessionMock, orgId);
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
      .from(documents)
      .where(eq(documents.number, "INV-R1"));
    const items = await dbHolder.current
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, header.id));
    expect(items).toHaveLength(2);
    expect(header.vatTotal).toBe("30.00");
    expect(header.taxExclusiveTotal).toBe("125.00");
  });

  it("refuses an invoice whose number is already on a typed invoice", async () => {
    const [contact] = await dbHolder.current
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgId));
    await insertInvoices(dbHolder.current, {
      orgId,
      contactId: contact.id,
      contactName: "Acme Co",
      number: "TYPED-1",
      issueDate: "2026-04-25",
    });

    const result = await commit(
      "invoices",
      lineRows({ invoiceNumber: "TYPED-1" }),
    );

    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect((result as { errorCsv: string }).errorCsv).toContain(
      "errorNumberTaken",
    );
  });

  it("refuses a credit note whose number is already on a typed credit note", async () => {
    const [contact] = await dbHolder.current
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgId));
    await insertCreditNotes(dbHolder.current, {
      orgId,
      contactId: contact.id,
      contactName: "Acme Co",
      number: "TYPED-CN-1",
      reason: "return",
      issueDate: "2026-04-25",
    });

    const result = await commit(
      "credit-notes",
      lineRows({ creditNoteNumber: "TYPED-CN-1", reason: "return" }),
    );

    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect((result as { errorCsv: string }).errorCsv).toContain(
      "errorNumberTaken",
    );
  });

  it("importing the same credit-note file twice keeps two lines and the same VAT", async () => {
    const rows = lineRows({ creditNoteNumber: "CN-R1", reason: "return" });
    await commit("credit-notes", rows);
    await commit("credit-notes", rows);

    const [header] = await dbHolder.current
      .select()
      .from(documents)
      .where(eq(documents.number, "CN-R1"));
    const items = await dbHolder.current
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, header.id));
    expect(items).toHaveLength(2);
    expect(header.vatTotal).toBe("30.00");
  });

  const expenseRow = (extra: Record<string, string>) => ({
    expenseDate: "2026-04-25",
    total: "100.00",
    supplierName: "Acme",
    ...extra,
  });
  const billByNumber = async (n: string) =>
    (
      await dbHolder.current
        .select()
        .from(documents)
        .where(and(eq(documents.orgId, orgId), eq(documents.number, n)))
    )[0];
  const billsOf = (org: string) =>
    dbHolder.current.select().from(documents).where(eq(documents.orgId, org));
  const paymentsOf = () =>
    dbHolder.current.select().from(payments).where(eq(payments.orgId, orgId));

  it("books a row as a bill with the file's number, unpaid without a date", async () => {
    await commit("expenses", [
      expenseRow({ supplierInvoiceNumber: "SUP-77", supplierName: "Acme" }),
    ]);
    expect(await billByNumber("SUP-77")).toMatchObject({
      kind: "bill",
      origin: "import",
      counterpartyName: "Acme",
      payableTotal: "100.00",
      paidTotal: "0.00",
    });
  });

  it("B29: a paid row is booked and paid, the same file again adds nothing", async () => {
    const rows = [
      expenseRow({
        supplierInvoiceNumber: "PAID-1",
        supplierName: "Acme",
        paymentDate: "2026-04-26",
      }),
    ];
    await commit("expenses", rows);
    const before = (await paymentsOf()).length;
    const again = await commit("expenses", rows);
    expect(again).toMatchObject({ created: 0, skipped: [{ row: 2 }] });
    expect(await billByNumber("PAID-1")).toMatchObject({
      paidTotal: "100.00",
    });
    expect(await paymentsOf()).toHaveLength(before);
  });

  it("B29: an unpaid row without a supplier is refused with its line", async () => {
    const result = await commit("expenses", [
      expenseRow({ supplierInvoiceNumber: "NOBODY", supplierName: "" }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    const csv = (result as { errorCsv: string }).errorCsv;
    expect(csv).toContain("errorSupplierRequired");
    expect(csv).toContain("\r\n2,");
  });

  it("B47: a voided imported bill is booked again by the same file", async () => {
    const rows = [
      expenseRow({ supplierInvoiceNumber: "AGAIN-1", supplierName: "Acme" }),
    ];
    await commit("expenses", rows);
    const first = await billByNumber("AGAIN-1");
    await applyTransition(dbHolder.current, {
      orgId,
      documentId: first.id,
      action: "void",
      voidReason: "entered in error",
    });
    expect(await commit("expenses", rows)).toMatchObject({ created: 1 });
  });

  it("B48: a minus total is refused with its line", async () => {
    const result = await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "MINUS-1",
        supplierName: "Acme",
        total: "-62.00",
        taxAmount: "-12.00",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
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
    expect((await billByNumber("X-CAT-1")).categoryId).toBe(categoryId);
    expect((await billByNumber("X-CAT-2")).categoryId).toBe(categoryId);
    expect((await billByNumber("X-CAT-3")).categoryId).toBeNull();
  });

  it("stores the exchange rate of a foreign-currency expense", async () => {
    await commit("expenses", [
      expenseRow({ supplierInvoiceNumber: "X-FX-1", currencyCode: "USD" }),
      expenseRow({ supplierInvoiceNumber: "X-FX-2", currencyCode: "EUR" }),
    ]);
    expect((await billByNumber("X-FX-1")).exchangeRate).toBe("0.92000000");
    expect((await billByNumber("X-FX-2")).exchangeRate).toBe("1.00000000");
  });

  it("blocks a row whose currency has no rate instead of storing rate 1", async () => {
    const result = await commit("expenses", [
      expenseRow({ supplierInvoiceNumber: "X-FX-3", currencyCode: "XYZ" }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(await billByNumber("X-FX-3")).toBeUndefined();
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
    expect(await billByNumber("X-NET-1")).toMatchObject({
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      payableTotal: "124.00",
    });
    expect(await billByNumber("X-NET-2")).toMatchObject({
      taxExclusiveTotal: "50.00",
      vatTotal: "0.00",
    });
    expect(await billByNumber("X-NET-4")).toBeUndefined();
  });

  it.each([
    ["124.01", "100.01"],
    ["123.98", "99.98"],
  ])(
    "books the file's total %s, the cents going to the net",
    async (total, net) => {
      const number = `X-CENT-${total}`;
      await commit("expenses", [
        expenseRow({
          supplierInvoiceNumber: number,
          total,
          taxAmount: "24.00",
          subtotal: "100.00",
        }),
      ]);
      expect(await billByNumber(number)).toMatchObject({
        payableTotal: total,
        taxExclusiveTotal: net,
        vatTotal: "24.00",
      });
    },
  );

  it("refuses a row three cents off its net and tax", async () => {
    const result = await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-CENT-3",
        total: "124.03",
        taxAmount: "24.00",
        subtotal: "100.00",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect((result as { errorCsv: string }).errorCsv).toContain(
      "errorTotalDiffers",
    );
  });

  it.each([
    ["the next year's", "A 1", "A 1", "2025-01-10", "2026-01-10", "124.00"],
    ["1/12 beside 11/2", "1/12", "11/2", "2026-04-25", "2026-04-26", "124.00"],
    ["a second with -", "-", "-", "2026-04-25", "2026-04-26", "124.00"],
    ["a second with 000", "000", "000", "2026-04-25", "2026-04-26", "124.00"],
    ["another total", "A 2", "A 2", "2026-04-25", "2026-04-26", "62.00"],
  ])(
    "books %s bill of a supplier",
    async (name, number, other, day, otherDay, total) => {
      const row = { supplierName: `Real ${name}`, total: "124.00" };
      await commit("expenses", [
        expenseRow({ ...row, supplierInvoiceNumber: number, expenseDate: day }),
      ]);
      const again = await commit("expenses", [
        expenseRow({
          ...row,
          total,
          supplierInvoiceNumber: other,
          expenseDate: otherDay,
        }),
      ]);
      expect(again).toMatchObject({ created: 1, failed: 0 });
    },
  );

  it.each([
    ["10.00", "1.94", "24.00"],
    ["124.00", "24.00", "24.00"],
    ["113.00", "13.00", "13.00"],
    ["124.00", "10.00", "8.77"],
  ])("a total of %s with VAT %s is booked at %s", async (total, vat, rate) => {
    const supplierInvoiceNumber = `R ${total} ${vat}`;
    await commit("expenses", [
      expenseRow({ supplierInvoiceNumber, total, taxAmount: vat }),
    ]);
    const bill = await billByNumber(supplierInvoiceNumber);
    const taxes = await dbHolder.current
      .select()
      .from(documentLineTaxes)
      .where(eq(documentLineTaxes.documentId, bill.id));
    expect(taxes.map((t) => [Number(t.rate), t.amount])).toEqual([
      [Number(rate), vat],
    ]);
  });

  it("skips a row whose number is written with other spaces", async () => {
    const synced = {
      supplierInvoiceNumber: "A 12",
      supplierName: "Spaced SA",
      total: "124.00",
    };
    await commit("expenses", [expenseRow(synced)]);
    const again = await commit("expenses", [
      expenseRow({
        ...synced,
        supplierInvoiceNumber: "A12",
        expenseDate: "2026-04-26",
      }),
    ]);
    expect(again).toMatchObject({ created: 0, failed: 1 });
  });

  it("skips a row whose supplier and number already have a bill", async () => {
    const synced = {
      supplierInvoiceNumber: "DUP-1",
      supplierName: "Synced SA",
      supplierVat: "123456789",
      total: "124.00",
    };
    await commit("expenses", [expenseRow(synced)]);
    // The same invoice written another way: another file row, not a replay.
    const again = await commit("expenses", [
      expenseRow({
        ...synced,
        supplierInvoiceNumber: "dup-1",
        supplierName: "SYNCED SA",
        supplierVat: "EL123456789",
        expenseDate: "2026-04-26",
      }),
    ]);
    expect(again).toMatchObject({ created: 0, failed: 1 });
    expect((again as { errorCsv: string }).errorCsv).toContain(
      "errorBillThere",
    );

    const other = await commit("expenses", [
      expenseRow({
        ...synced,
        supplierName: "Other",
        supplierVat: "999999999",
      }),
    ]);
    expect(other).toMatchObject({ created: 1, failed: 0 });
  });

  it("refuses a row whose VAT is more than its net", async () => {
    const result = await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-RATE",
        total: "30.00",
        taxAmount: "20.00",
        subtotal: "10.00",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect((result as { errorCsv: string }).errorCsv).toContain("errorVatRate");
    expect(await billByNumber("X-RATE")).toBeUndefined();
  });

  it("refuses a row whose net and tax do not add up to the total", async () => {
    const result = await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-NET-3",
        total: "124",
        taxAmount: "24",
        subtotal: "99.00",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect((result as { errorCsv: string }).errorCsv).toContain(
      "errorTotalDiffers",
    );
  });

  const coffee = (day: string, extra: Record<string, string> = {}) => ({
    expenseDate: day,
    total: "2.50",
    supplierName: "Cafe",
    paymentDate: day,
    supplierInvoiceNumber: "",
    notes: "",
    ...extra,
  });
  const billsOn = async (day: string) =>
    (await billsOf(orgId)).filter((d) => d.issueDate === day).length;
  const alreadyThere = (...rows: number[]) =>
    rows.map((row) => ({ row, message: { key: "skippedAlreadyThere" } }));

  it("imports identical rows of one file, and none of them a second time", async () => {
    const two = [coffee("2026-05-01"), coffee("2026-05-01")];
    expect(await commit("expenses", two)).toMatchObject({
      created: 2,
      skipped: [],
    });
    expect(await commit("expenses", two)).toMatchObject({
      created: 0,
      skipped: alreadyThere(2, 3),
    });
    // Uploaded alone, as from an error file, the second one reads as the first.
    expect(await commit("expenses", [two[1]])).toMatchObject({
      created: 0,
      skipped: alreadyThere(2),
    });
    expect(await billsOn("2026-05-01")).toBe(2);
  });

  it("adds only the third coffee of a longer file", async () => {
    const row = coffee("2026-05-02");
    await commit("expenses", [row, row]);
    expect(await commit("expenses", [row, row, row])).toMatchObject({
      created: 1,
      skipped: alreadyThere(2, 3),
    });
  });

  it("counts rows that differ only outside the import key", async () => {
    const result = await commit("expenses", [
      coffee("2026-05-03", { notes: "morning" }),
      coffee("2026-05-03", { notes: "evening" }),
    ]);
    expect(result).toMatchObject({ created: 2, skipped: [] });
  });

  it("counts identical rows over the whole file, not over one call", async () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      coffee("2026-05-04", i === 0 || i === 59 ? {} : { total: `${i + 10}` }),
    );
    expect(await commit("expenses", rows)).toMatchObject({
      created: 60,
      skipped: [],
    });
    const again = await commit("expenses", rows);
    expect(again.ok && again.skipped.map((s) => s.row)).toEqual(
      rows.map((_, i) => i + 2),
    );
  });

  it("keeps the count of one currency apart from another", async () => {
    const usd = coffee("2026-05-07", { currencyCode: "USD" });
    const eur = coffee("2026-05-07", { currencyCode: "EUR" });
    expect(
      await commit("expenses", [{ ...usd, paymentDate: "soon" }, eur]),
    ).toMatchObject({ created: 1, failed: 1 });
    expect(await commit("expenses", [usd, eur])).toMatchObject({
      created: 1,
      skipped: alreadyThere(3),
    });
    expect(await billsOn("2026-05-07")).toBe(2);
  });

  it("adds a row of another currency put above the old ones", async () => {
    const usd = coffee("2026-05-08", { currencyCode: "USD" });
    const eur = coffee("2026-05-08", { currencyCode: "EUR" });
    await commit("expenses", [eur]);
    expect(await commit("expenses", [usd, eur])).toMatchObject({
      created: 1,
      skipped: alreadyThere(3),
    });
    expect(await billsOn("2026-05-08")).toBe(2);
  });

  it("lists the second of two rows with one number from one supplier", async () => {
    const row = coffee("2026-05-05", { supplierInvoiceNumber: "TWICE-1" });
    expect(await commit("expenses", [row, row])).toMatchObject({
      created: 1,
      skipped: alreadyThere(3),
    });
  });

  it("imports one number of two suppliers as two expenses", async () => {
    const result = await commit("expenses", [
      coffee("2026-05-06", { supplierInvoiceNumber: "001" }),
      coffee("2026-05-06", {
        supplierInvoiceNumber: "001",
        supplierName: "Bakery",
      }),
    ]);
    expect(result).toMatchObject({ created: 2, skipped: [] });
  });

  it("uses the organisation's currency and seeded categories for a new org", async () => {
    const [usdOrg] = await dbHolder.current
      .insert(organisations)
      .values({
        name: "Usd",
        slug: "t-import-usd",
        timeZone: "Europe/Athens",
        countryCode: "GR",
        defaultCurrency: "USD",
      })
      .returning();
    await signIn(dbHolder.current, getSessionMock, usdOrg.id);
    await commit("expenses", [
      expenseRow({
        supplierInvoiceNumber: "X-USD-1",
        categoryCode: "gr_travel",
      }),
    ]);
    const [row] = await billsOf(usdOrg.id);
    expect(row.currencyCode).toBe("USD");
    expect(row.exchangeRate).toBe("1.00000000");
    expect(row.categoryId).not.toBeNull();
  });
});
