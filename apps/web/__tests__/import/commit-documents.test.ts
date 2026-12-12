import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { eq } from "drizzle-orm";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  creditNotes,
} from "@opentab/db/schema";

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
  unitPrice: "100.00",
  taxRate: "24",
  ...extra,
});

describe("commitImport: invoice currency and whole documents", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;
  const invoiceByNumber = async (n: string) =>
    (
      await db().select().from(invoices).where(eq(invoices.invoiceNumber, n))
    )[0];
  const contactCount = async (name: string) =>
    (await db().select().from(contacts).where(eq(contacts.displayName, name)))
      .length;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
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
      exchangeRate: "0.920000",
    });
  });

  it("gives a row with no currency the organisation's currency", async () => {
    await commit("invoices", [
      line({ invoiceNumber: "D-EMPTY", currencyCode: "" }),
    ]);
    expect(await invoiceByNumber("D-EMPTY")).toMatchObject({
      currencyCode: "GBP",
      exchangeRate: "1.000000",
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
      .from(creditNotes)
      .where(eq(creditNotes.creditNoteNumber, "C-USD"));
    expect(cn).toMatchObject({ currencyCode: "USD", exchangeRate: "0.920000" });
  });

  it("rows without a number stand alone", async () => {
    const result = await commit("invoices", [
      line({ invoiceNumber: "", total: "10.00", currencyCode: "GBP" }),
      line({ invoiceNumber: "", total: "20.00", currencyCode: "XYZ" }),
    ]);
    expect(result).toMatchObject({ created: 1, failed: 1 });
  });

  // contactVatNumber is varchar(50): a longer value is refused by the database.
  const longVat = "9".repeat(60);
  const itemCount = async (invoiceId: string) =>
    (
      await db()
        .select()
        .from(invoiceItems)
        .where(eq(invoiceItems.invoiceId, invoiceId))
    ).length;

  it("a refused later row of a document: no lines, error CSV keeps the row values", async () => {
    const result = await commit("invoices", [
      line({ invoiceNumber: "R-LATER", itemName: "A", contactVatNumber: "" }),
      line({
        invoiceNumber: "R-LATER",
        itemName: "B",
        contactVatNumber: longVat,
      }),
    ]);
    expect(result).toMatchObject({ created: 1, failed: 1 });
    expect(result.errorCsv).toContain("errorRowRefused");
    expect(result.errorCsv).toContain(longVat);
    const inv = await invoiceByNumber("R-LATER");
    expect(await itemCount(inv.id)).toBe(0);
  });

  it("a refused document row split across two batches is refused whole", async () => {
    const filler = Array.from({ length: 99 }, (_, i) =>
      line({ invoiceNumber: `R-FILL-${i}`, contactVatNumber: "" }),
    );
    // Rows 101 (end of batch 1) and 102 (start of batch 2) share a number.
    const result = await commit("invoices", [
      ...filler,
      line({
        invoiceNumber: "R-SPLIT",
        itemName: "A",
        contactVatNumber: longVat,
      }),
      line({ invoiceNumber: "R-SPLIT", itemName: "B", contactVatNumber: "" }),
    ]);
    expect(result).toMatchObject({ created: 99, failed: 2 });
    expect(await invoiceByNumber("R-SPLIT")).toBeUndefined();
  });

  it("credit notes: a refused later row gets no line either", async () => {
    const result = await commit("credit-notes", [
      line({
        creditNoteNumber: "RC-1",
        reason: "return",
        itemName: "A",
        contactVatNumber: "",
      }),
      line({
        creditNoteNumber: "RC-1",
        reason: "return",
        itemName: "B",
        contactVatNumber: longVat,
      }),
    ]);
    expect(result.failed).toBe(1);
    expect(result.errorCsv).toContain("errorRowRefused");
  });
});
