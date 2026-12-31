import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { eq, sql } from "drizzle-orm";
import { organisations, contacts, documents } from "@opentab/db/schema";

// Commit: currency and exchange rate of invoices and credit notes, and
// numbered documents that are imported whole or not at all.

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
// inOrg opens its transaction on the app pool.
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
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
  skippedByUser: number[] = [],
) {
  fakeFileBuffer.current = Buffer.from(rowsToCsv(rows));
  const mapping = Object.fromEntries(
    Object.keys(rows[0]).map((h) => [h, h]),
  ) as Record<string, string>;
  return (await commitImport({
    entityKey,
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping,
    skippedByUser,
    autoCreateToggles: {},
  })) as {
    created: number;
    failed: number;
    skippedByUser: number;
    errorCsv: string | null;
  };
}

const line = (extra: Record<string, string>) => ({
  issueDate: "2026-04-25",
  contactName: "Acme Co",
  total: "100.00",
  itemName: "Hours",
  quantity: "1",
  unitPrice: extra.total ?? "100.00",
  taxRate: "0",
  ...extra,
});

describe("commitImport: invoice currency and whole documents", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;
  const invoiceByNumber = async (n: string) =>
    (await db().select().from(documents).where(eq(documents.number, n)))[0];
  const contactCount = async (name: string) =>
    (await db().select().from(contacts).where(eq(contacts.displayName, name)))
      .length;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    for (const [table, column] of [
      ["document", "counterparty_tax_id"],
      ["document_line", "name"],
      ["contact_identifier", "value"],
    ]) {
      await ctx.db.execute(
        sql.raw(
          `ALTER TABLE ${table} ADD CONSTRAINT t_refuse_${table} CHECK (${column} IS DISTINCT FROM '${table === "contact_identifier" ? "REFUSEME1" : "REFUSE-ME-1"}')`,
        ),
      );
    }
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({
        name: "Test",
        slug: "t-import-docs",
        countryCode: "GR",
        defaultCurrency: "GBP",
      })
      .returning();
    await ctx.db
      .insert(contacts)
      .values({ orgId: org.id, displayName: "Acme Co" });
    getSessionMock.mockResolvedValue({
      org: { id: org.id },
      user: { id: "user-1" },
      role: "owner",
    });
  });
  afterAll(async () => teardown());

  it("stores the currency and the rate of a USD invoice, not EUR and 1", async () => {
    await commit("invoices", [
      line({ invoiceNumber: "D-USD", currencyCode: "USD" }),
    ]);
    expect(await invoiceByNumber("D-USD")).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
  });

  it("gives a row with no currency the organisation's currency", async () => {
    await commit("invoices", [
      line({ invoiceNumber: "D-EMPTY", currencyCode: "" }),
    ]);
    expect(await invoiceByNumber("D-EMPTY")).toMatchObject({
      currencyCode: "GBP",
      exchangeRate: "1.00000000",
    });
  });

  it("refuses the whole document when one row has an error and names the bad row", async () => {
    const result = await commit("invoices", [
      line({ invoiceNumber: "D-BAD", currencyCode: "GBP", itemName: "A" }),
      line({
        invoiceNumber: "D-BAD",
        currencyCode: "GBP",
        itemName: "B",
        total: "abc",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect(await invoiceByNumber("D-BAD")).toBeUndefined();
    expect(result.errorCsv).toContain("errorDocumentRefused");
  });

  it("makes no stub contact for a refused document", async () => {
    await commit("invoices", [
      line({
        invoiceNumber: "D-STUB",
        currencyCode: "XYZ",
        contactName: "Never Created Ltd",
      }),
    ]);
    expect(await contactCount("Never Created Ltd")).toBe(0);
  });

  it("an unticked line row skips the whole document", async () => {
    const result = await commit(
      "invoices",
      [
        line({ invoiceNumber: "D-UN1", itemName: "A" }),
        line({ invoiceNumber: "D-UN1", itemName: "B" }),
      ],
      [3],
    );
    expect(result).toMatchObject({ created: 0, failed: 0, skippedByUser: 2 });
    expect(await invoiceByNumber("D-UN1")).toBeUndefined();
  });

  it("an unticked header row skips the whole document, others still import", async () => {
    const result = await commit(
      "invoices",
      [
        line({ invoiceNumber: "D-UN2", itemName: "A" }),
        line({ invoiceNumber: "D-UN2", itemName: "B" }),
        line({ invoiceNumber: "D-OK2" }),
      ],
      [2],
    );
    expect(result).toMatchObject({ created: 1, skippedByUser: 2 });
    expect(await invoiceByNumber("D-UN2")).toBeUndefined();
    expect(await invoiceByNumber("D-OK2")).toBeDefined();
  });

  it("an unticked row with an error counts as skipped, not failed", async () => {
    const result = await commit(
      "invoices",
      [line({ invoiceNumber: "D-UN3", total: "abc" })],
      [2],
    );
    expect(result).toMatchObject({ created: 0, failed: 0, skippedByUser: 1 });
  });

  it("an unticked document creates no new contact", async () => {
    await commit(
      "invoices",
      [line({ invoiceNumber: "D-UN4", contactName: "Unticked Stub Ltd" })],
      [2],
    );
    expect(await contactCount("Unticked Stub Ltd")).toBe(0);
  });

  it("refuses a whole document whose rows name different currencies", async () => {
    const result = await commit("invoices", [
      line({ invoiceNumber: "D-MIX", currencyCode: "USD", itemName: "A" }),
      line({ invoiceNumber: "d-mix", currencyCode: "", itemName: "B" }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect(result.errorCsv).toContain("errorMixedCurrencies");
    expect(await invoiceByNumber("D-MIX")).toBeUndefined();
  });

  it("credit notes: a USD note keeps its currency and rate", async () => {
    await commit("credit-notes", [
      line({
        creditNoteNumber: "C-USD",
        currencyCode: "USD",
        reason: "return",
      }),
    ]);
    const [cn] = await db()
      .select()
      .from(documents)
      .where(eq(documents.number, "C-USD"));
    expect(cn).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
  });

  it("rows without a number stand alone", async () => {
    const result = await commit("invoices", [
      line({ invoiceNumber: "", total: "10.00", currencyCode: "GBP" }),
      line({ invoiceNumber: "", total: "20.00", currencyCode: "XYZ" }),
    ]);
    expect(result).toMatchObject({ created: 1, failed: 1 });
  });

  // A test-only CHECK makes the database refuse this VAT value; the preview
  // cannot know it, so the retry path is tested.
  const longVat = "REFUSE-ME-1";
  it("a refused later row refuses the whole document: no header, no lines, row values kept", async () => {
    const result = await commit("invoices", [
      line({
        total: "200.00",
        unitPrice: "100.00",
        invoiceNumber: "R-LATER",
        itemName: "A",
        contactVatNumber: "",
      }),
      line({
        total: "200.00",
        unitPrice: "100.00",
        invoiceNumber: "R-LATER",
        itemName: longVat,
        contactVatNumber: "",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect(result.errorCsv).toContain("errorRowRefused");
    expect(result.errorCsv).toContain(longVat);
    expect(await invoiceByNumber("R-LATER")).toBeUndefined();
  });

  const fillers = () =>
    Array.from({ length: 99 }, (_, i) =>
      line({ invoiceNumber: `R-FILL-${i}`, contactVatNumber: "" }),
    );

  it("a document at the end of a full batch is refused whole, bad row first or last", async () => {
    for (const [name, items] of [
      ["R-SPLIT-A", [longVat, "A"]],
      ["R-SPLIT-B", ["A", longVat]],
    ] as const) {
      const result = await commit("invoices", [
        ...fillers().map((r, i) => ({
          ...r,
          invoiceNumber: `${name}-${i}`,
        })),
        line({
          total: "200.00",
          unitPrice: "100.00",
          invoiceNumber: name,
          itemName: items[0],
          contactVatNumber: "",
        }),
        line({
          total: "200.00",
          unitPrice: "100.00",
          invoiceNumber: name,
          itemName: items[1],
          contactVatNumber: "",
        }),
      ]);
      expect(result).toMatchObject({ created: 99, failed: 2 });
      expect(await invoiceByNumber(name)).toBeUndefined();
    }
  });

  it("expenses: a bad date, an oversized amount and a good row import 1 and report 2 failed", async () => {
    const expense = (extra: Record<string, string>) => ({
      expenseDate: "2026-04-25",
      total: "10.00",
      supplierInvoiceNumber: "",
      supplierName: "Supplier SA",
      ...extra,
    });
    const result = await commit("expenses", [
      expense({
        supplierInvoiceNumber: "AC5-BAD-DATE",
        expenseDate: "2026-02-31",
      }),
      expense({ supplierInvoiceNumber: "AC5-BIG", total: "99999999999.00" }),
      expense({ supplierInvoiceNumber: "AC5-GOOD" }),
    ]);
    expect(result).toMatchObject({ created: 1, failed: 2 });
    expect(result.errorCsv).toContain("AC5-BAD-DATE");
    expect(result.errorCsv).toContain("AC5-BIG");
  });

  it("credit notes: a refused later row refuses the whole document", async () => {
    const result = await commit("credit-notes", [
      line({
        total: "200.00",
        unitPrice: "100.00",
        creditNoteNumber: "RC-1",
        reason: "return",
        itemName: "A",
        contactVatNumber: "",
      }),
      line({
        total: "200.00",
        unitPrice: "100.00",
        creditNoteNumber: "RC-1",
        reason: "return",
        itemName: longVat,
        contactVatNumber: "",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect(result.errorCsv).toContain("errorRowRefused");
  });

  it("a document the database refuses leaves no new contact; the rest import", async () => {
    const result = await commit("invoices", [
      line({
        invoiceNumber: "S-BAD",
        contactName: "Stub Bad Ltd",
        contactVatNumber: longVat,
      }),
      line({
        invoiceNumber: "S-GOOD",
        contactName: "Acme Co",
        contactVatNumber: "",
      }),
    ]);
    expect(result).toMatchObject({ created: 1, failed: 1 });
    expect(result.errorCsv).toContain("errorRowRefused");
    expect(result.errorCsv).toContain(longVat);
    expect(await invoiceByNumber("S-BAD")).toBeUndefined();
    expect(await invoiceByNumber("S-GOOD")).toBeDefined();
    expect(await contactCount("Stub Bad Ltd")).toBe(0);
  });

  it("refuses a document with more than 1000 rows, other documents import", async () => {
    const big = Array.from({ length: 1001 }, (_, i) =>
      line({
        invoiceNumber: "BIG-1",
        itemName: `Item ${i}`,
        contactVatNumber: "",
      }),
    );
    const result = await commit("invoices", [
      ...big,
      line({ invoiceNumber: "BIG-OK", contactVatNumber: "" }),
    ]);
    expect(result).toMatchObject({ created: 1, failed: 1001 });
    expect(result.errorCsv).toContain("errorDocumentTooLong");
    expect(await invoiceByNumber("BIG-1")).toBeUndefined();
    expect(await invoiceByNumber("BIG-OK")).toBeDefined();
  });
});
