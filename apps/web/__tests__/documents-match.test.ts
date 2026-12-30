import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  countryIntegrationSubmissions,
  documentFlags,
  expenses,
  inboundDocuments,
  contacts,
  organisations,
} from "@opentab/db/schema";
import { insertInvoices } from "./helpers/sale-rows";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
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

import {
  ingestSourceRecord,
  normalizeDocumentNumber,
  normalizeTaxId,
  reconcileDocument,
} from "@/lib/documents";
import { identityOfRow } from "@/lib/documents/identity";
import { findSubmittedInvoice } from "@/lib/documents/match";

describe("normalizeDocumentNumber", () => {
  it.each([
    ["TPY 0012", "TPY12"],
    ["TPY12", "TPY12"],
    ["tpy-0012", "TPY12"],
    ["A-001/0002", "A12"],
    ["000", ""],
    ["  ", ""],
    ["INV.2026.0100", "INV2026100"],
    ["INV:7", "INV7"],
    ["2026(12)", "202612"],
    ["2026/12", "202612"],
    ["#0057", "57"],
    ["INV_7", "INV7"],
  ])("%s -> %s", (raw, expected) => {
    expect(normalizeDocumentNumber(raw)).toBe(expected);
  });

  it("treats zero-padded and plain numbers as equal", () => {
    expect(normalizeDocumentNumber("TPY 0012")).toBe(
      normalizeDocumentNumber("TPY12"),
    );
  });
});

describe("normalizeDocumentNumber keeps different numbers apart", () => {
  it.each([
    ["INV:7", "INV:8"],
    ["INV:7", "INX:7"],
    ["2026(12)", "2026(21)"],
    ["ΤΠΥ:12", "ΑΛΠ:12"],
    // Letters and vowel signs of other scripts are part of the number.
    ["Д-5", "5"],
    ["\u0915\u093f 5", "\u0915\u0940 5"],
  ])("%s is not %s", (a, b) => {
    expect(normalizeDocumentNumber(a)).not.toBe(normalizeDocumentNumber(b));
  });
});

describe("normalizeDocumentNumber Greek letters", () => {
  it.each([
    ["ΤΠΥ 12", "TPY 12"],
    ["ΤΠΥ 0012", "TPY12"],
    ["ΤΡΥ 12", "TPY 12"],
    ["τπυ-12", "TPY12"],
    ["ΤΠΎ 12", "TPY12"],
    ["ΑΛΠ 5", "ALP5"],
  ])("%s equals %s", (greek, latin) => {
    expect(normalizeDocumentNumber(greek)).toBe(normalizeDocumentNumber(latin));
  });

  it("keeps different series apart", () => {
    expect(normalizeDocumentNumber("ΤΠΥ 12")).not.toBe(
      normalizeDocumentNumber("ΤΠΑ 12"),
    );
  });
});

describe("normalizeTaxId", () => {
  it.each([
    ["EL123456789", "GR", "123456789"],
    ["gr 123 456 789", "GR", "123456789"],
    ["EL-123.456.789", "GR", "123456789"],
    ["123456789", "GR", "123456789"],
    ["DE123456789", "GR", "DE123456789"],
    ["DE123456789", "DE", "123456789"],
    ["EL123456789", "DE", "EL123456789"],
    ["EL123456789", null, "EL123456789"],
  ])("%s for org country %s is %s", (raw, country, expected) => {
    expect(normalizeTaxId(raw, country)).toBe(expected);
  });
});

describe("stored rows against the books", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let slugCounter = 0;

  async function stored(
    org: string,
    fields: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) {
    slugCounter += 1;
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: org,
        countryCode: "GR",
        kind: "invoice",
        externalRef: `M-${slugCounter}`,
        counterpartyTaxId: "123456789",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 0012",
        documentNumberNormalized: "TPY12",
        ...fields,
      })
      .returning();
    return row;
  }

  /** What `reconcileDocument` decides for a stored row, from its stored columns only. */
  async function decisionOf(
    org: string,
    rowId: string,
    options: { fillProposal?: { total: string; taxAmount: string } } = {},
  ) {
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, rowId));
    return reconcileDocument(
      dbHolder.current,
      org,
      identityOfRow(row),
      options,
    );
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "match-a");
    otherOrgId = await seedOrg(ctx.db, "match-b");
  });

  afterAll(async () => {
    await teardown();
  });

  it("links on tax id, normalised number and total (zero padding ignored)", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "TPY12",
      contactVatNumber: "EL123456789",
    });
    const doc = await stored(orgId, { documentNumberNormalized: "TPY12" });

    const result = await decisionOf(orgId, doc.id);

    expect(result).toEqual({
      kind: "link",
      target: { type: "expense", id: expense.id },
      via: "number_amount",
    });
  });

  it("reads the stored normalised column, not the raw payload", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "ZZ77",
      contactVatNumber: "555555555",
    });
    const viaColumn = await stored(orgId, {
      counterpartyTaxId: "555555555",
      documentNumber: null,
      documentNumberNormalized: "ZZ77",
      rawPayloadJson: { number: "something else" },
    });
    const viaPayloadOnly = await stored(orgId, {
      counterpartyTaxId: "555555555",
      documentNumber: null,
      documentNumberNormalized: null,
      rawPayloadJson: { number: "ZZ77" },
    });

    expect(await decisionOf(orgId, viaColumn.id)).toMatchObject({
      kind: "link",
      target: { id: expense.id },
    });
    expect(await decisionOf(orgId, viaPayloadOnly.id)).not.toMatchObject({
      kind: "link",
    });
  });

  it("reviews, and never links, when the total differs", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "MM5",
      contactVatNumber: "222222222",
    });
    const doc = await stored(orgId, {
      counterpartyTaxId: "222222222",
      documentNumberNormalized: "MM5",
      amount: "130.00",
    });

    expect(await decisionOf(orgId, doc.id)).toMatchObject({
      kind: "review",
      reason: "values_differ",
      candidates: [{ type: "expense", id: expense.id }],
    });
  });

  it("suggests the expense within 7 days when a number is missing", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: null,
      contactVatNumber: "333333333",
      expenseDate: "2026-03-10",
    });
    const doc = await stored(orgId, {
      counterpartyTaxId: "333333333",
      issueDate: "2026-03-17",
    });

    expect(await decisionOf(orgId, doc.id)).toEqual({
      kind: "new",
      suggestion: { expenseId: expense.id },
    });
  });

  it("does not review a near duplicate in a different currency", async () => {
    await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: null,
      contactVatNumber: "313131313",
      expenseDate: "2026-03-10",
      currencyCode: "USD",
    });
    const doc = await stored(orgId, {
      counterpartyTaxId: "313131313",
      issueDate: "2026-03-11",
      currency: "EUR",
    });

    expect(await decisionOf(orgId, doc.id)).toMatchObject({ kind: "new" });
  });

  it("decides new 8 days apart", async () => {
    await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: null,
      contactVatNumber: "444444444",
      expenseDate: "2026-03-10",
    });
    const doc = await stored(orgId, {
      counterpartyTaxId: "444444444",
      issueDate: "2026-03-18",
    });

    expect(await decisionOf(orgId, doc.id)).toEqual({ kind: "new" });
  });

  it("does not treat a foreign-prefixed tax ID as the bare domestic number", async () => {
    await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "FX1",
      contactVatNumber: "DE987654321",
    });
    const bare = await stored(orgId, {
      counterpartyTaxId: "987654321",
      documentNumberNormalized: "FX1",
    });
    const foreign = await stored(orgId, {
      counterpartyTaxId: "DE987654321",
      documentNumberNormalized: "FX1",
    });

    expect(await decisionOf(orgId, bare.id)).toEqual({ kind: "new" });
    expect(await decisionOf(orgId, foreign.id)).toMatchObject({
      kind: "link",
    });
  });

  it("matches a bare, EL and GR prefixed number for a Greek org", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "PR1",
      contactVatNumber: "gr 135 792 468",
    });
    for (const taxId of ["135792468", "EL135792468"]) {
      const doc = await stored(orgId, {
        counterpartyTaxId: taxId,
        documentNumberNormalized: "PR1",
      });
      expect(await decisionOf(orgId, doc.id)).toMatchObject({
        kind: "link",
        target: { id: expense.id },
      });
      // A waiting record is a candidate for the next one: keep one at a time.
      await dbHolder.current
        .delete(inboundDocuments)
        .where(eq(inboundDocuments.id, doc.id));
    }
  });

  it("strips nothing for an organisation without a country", async () => {
    const orgNoCountry = await seedOrg(dbHolder.current, "match-nocountry");
    await dbHolder.current
      .update(organisations)
      .set({ countryCode: null })
      .where(eq(organisations.id, orgNoCountry));
    await seedExpense(dbHolder.current, orgNoCountry, {
      supplierInvoiceNumber: "NC1",
      contactVatNumber: "EL246813579",
    });
    const same = await stored(orgNoCountry, {
      counterpartyTaxId: "EL246813579",
      documentNumberNormalized: "NC1",
    });
    const bare = await stored(orgNoCountry, {
      counterpartyTaxId: "246813579",
      documentNumberNormalized: "NC1",
    });

    expect(await decisionOf(orgNoCountry, same.id)).toMatchObject({
      kind: "link",
    });
    expect(await decisionOf(orgNoCountry, bare.id)).toEqual({ kind: "new" });
  });

  it("never matches another org's expense", async () => {
    await seedExpense(dbHolder.current, otherOrgId, {
      supplierInvoiceNumber: "OO1",
      contactVatNumber: "666666666",
    });
    const doc = await stored(orgId, {
      counterpartyTaxId: "666666666",
      documentNumberNormalized: "OO1",
    });

    expect(await decisionOf(orgId, doc.id)).toEqual({ kind: "new" });
  });

  it("finds the invoice sent under a MARK, only in its own org", async () => {
    const [contact] = await dbHolder.current
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    const [invoice] = await insertInvoices(dbHolder.current, {
      orgId,
      contactId: contact.id,
      contactName: "Client",
      issueDate: "2026-03-10",
    });
    await dbHolder.current.insert(countryIntegrationSubmissions).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      documentId: invoice.id,
      externalId: "400001234567890",
    });

    expect(
      await findSubmittedInvoice(dbHolder.current, orgId, "400001234567890"),
    ).toBe(invoice.id);
    expect(
      await findSubmittedInvoice(dbHolder.current, orgId, "400009999999999"),
    ).toBeNull();
    expect(
      await findSubmittedInvoice(dbHolder.current, orgId, null),
    ).toBeNull();
    expect(
      await findSubmittedInvoice(
        dbHolder.current,
        crypto.randomUUID(),
        "400001234567890",
      ),
    ).toBeNull();
  });

  describe("90-day number window", () => {
    const stub = (taxId: string, fields = {}) => ({
      counterpartyTaxId: taxId,
      documentNumberNormalized: "WIN1",
      ...fields,
    });

    it("links a same-number document dated 20 days apart", async () => {
      const expense = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000001",
        expenseDate: "2026-02-18",
      });
      const doc = await stored(orgId, stub("600000001"));

      expect(await decisionOf(orgId, doc.id)).toEqual({
        kind: "link",
        target: { type: "expense", id: expense.id },
        via: "number_amount",
      });
    });

    it("does not link a same-number, same-total document 11 months apart", async () => {
      await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000002",
        expenseDate: "2025-04-10",
      });
      const doc = await stored(orgId, stub("600000002"));

      expect(await decisionOf(orgId, doc.id)).toEqual({ kind: "new" });
    });

    it("raises no mismatch for a different total 11 months apart", async () => {
      await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000003",
        expenseDate: "2025-04-10",
      });
      const doc = await stored(orgId, stub("600000003", { amount: "99.00" }));

      expect(await decisionOf(orgId, doc.id)).toEqual({ kind: "new" });
    });

    it("still raises a mismatch for a different total inside the window", async () => {
      const expense = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000004",
        expenseDate: "2026-02-18",
      });
      const doc = await stored(orgId, stub("600000004", { amount: "99.00" }));

      expect(await decisionOf(orgId, doc.id)).toMatchObject({
        kind: "review",
        candidates: [{ type: "expense", id: expense.id }],
      });
    });

    it("flags instead of picking one when two expenses of that number agree", async () => {
      const older = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000005",
        expenseDate: "2026-01-20",
      });
      const newer = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000005",
        expenseDate: "2026-03-08",
      });
      const doc = await stored(orgId, stub("600000005"));

      expect(await decisionOf(orgId, doc.id)).toMatchObject({
        kind: "review",
        reason: "several",
        candidates: expect.arrayContaining([
          { type: "expense", id: older.id },
          { type: "expense", id: newer.id },
        ]),
      });
    });

    it("prefers the farther candidate whose booked VAT agrees over the closer 0% one", async () => {
      const closer = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000007",
        expenseDate: "2026-03-08",
        total: "119.00",
        taxAmount: "0.00",
        taxRate: "0.00",
      });
      const farther = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000007",
        expenseDate: "2026-02-18",
        total: "119.00",
        taxAmount: "24.00",
      });
      const doc = await stored(
        orgId,
        stub("600000007", {
          amount: "119.00",
          bookedVat: "24.00",
          rawPayloadJson: {
            invoiceSummary: {
              totalNetValue: "100.00",
              totalVatAmount: "24.00",
              totalWithheldAmount: "5.00",
            },
          },
        }),
      );

      expect(await decisionOf(orgId, doc.id)).toEqual({
        kind: "link",
        target: { type: "expense", id: farther.id },
        via: "number_amount",
      });
    });

    it("does not bridge to a nearer 0-VAT candidate when the fill would write a different total", async () => {
      const nearer = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000008",
        expenseDate: "2026-03-08",
        total: "125.00",
        taxAmount: "0.00",
        taxRate: "0.00",
      });
      const farther = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000008",
        expenseDate: "2026-03-20",
        total: "125.00",
        taxAmount: "24.00",
      });
      const doc = await stored(
        orgId,
        stub("600000008", {
          amount: "125.00",
          bookedVat: "24.00",
          rawPayloadJson: {
            invoiceHeader: { invoiceType: "1.1", issueDate: "2026-03-10" },
            invoiceDetails: [
              { netValue: "100.00", vatAmount: "24.00", vatCategory: 1 },
            ],
            invoiceSummary: {
              totalNetValue: "100.00",
              totalVatAmount: "24.00",
              totalWithheldAmount: "0.00",
              totalFeesAmount: "0.00",
              totalStampDutyAmount: "0.00",
              totalOtherTaxesAmount: "0.00",
              totalDeductionsAmount: "0.00",
              totalGrossValue: "0.00",
            },
          },
        }),
      );

      // The fill would write 124.00 (100.00 net + 24.00 VAT), not the nearer
      // candidate's 125.00, so the bridge is refused and the farther candidate,
      // whose booked VAT already agrees, wins.
      expect(
        await decisionOf(orgId, doc.id, {
          fillProposal: { total: "124.00", taxAmount: "24.00" },
        }),
      ).toEqual({
        kind: "link",
        target: { type: "expense", id: farther.id },
        via: "number_amount",
      });
    });

    it("bridges a same-total 0-VAT candidate the fill can write", async () => {
      const fillable = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000009",
        expenseDate: "2026-03-12",
        total: "124.00",
        taxAmount: "0.00",
        taxRate: "0.00",
      });
      const farther = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000009",
        expenseDate: "2026-03-08",
        total: "125.00",
        taxAmount: "24.00",
      });
      const doc = await stored(
        orgId,
        stub("600000009", {
          bookedVat: "24.00",
          rawPayloadJson: {
            invoiceHeader: { invoiceType: "1.1", issueDate: "2026-03-10" },
            invoiceDetails: [
              { netValue: "100.00", vatAmount: "24.00", vatCategory: 1 },
            ],
            invoiceSummary: {
              totalNetValue: "100.00",
              totalVatAmount: "24.00",
              totalWithheldAmount: "0.00",
              totalFeesAmount: "0.00",
              totalStampDutyAmount: "0.00",
              totalOtherTaxesAmount: "0.00",
              totalDeductionsAmount: "0.00",
              totalGrossValue: "0.00",
            },
          },
        }),
      );

      expect(
        await decisionOf(orgId, doc.id, {
          fillProposal: { total: "124.00", taxAmount: "24.00" },
        }),
      ).toEqual({
        kind: "link",
        target: { type: "expense", id: fillable.id },
        via: "number_amount",
      });
    });

    it("skips a nearer candidate when the fill would write the wrong VAT", async () => {
      await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000011",
        expenseDate: "2026-03-11",
        total: "124.00",
        taxAmount: "0.00",
        taxRate: "0.00",
      });
      const farther = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000011",
        expenseDate: "2026-03-20",
        total: "124.00",
        taxAmount: "24.00",
      });
      const doc = await stored(
        orgId,
        stub("600000011", {
          bookedVat: "24.00",
          rawPayloadJson: {
            invoiceHeader: { invoiceType: "1.1", issueDate: "2026-03-10" },
            invoiceDetails: [
              { netValue: "101.00", vatAmount: "23.00", vatCategory: 1 },
            ],
            invoiceSummary: {
              totalNetValue: "101.00",
              totalVatAmount: "23.00",
              totalWithheldAmount: "0.00",
              totalFeesAmount: "0.00",
              totalStampDutyAmount: "0.00",
              totalOtherTaxesAmount: "0.00",
              totalDeductionsAmount: "0.00",
              totalGrossValue: "124.00",
            },
          },
        }),
      );

      // The proposal totals €124 but would write €23, not the record's €24.
      expect(
        await decisionOf(orgId, doc.id, {
          fillProposal: { total: "124.00", taxAmount: "23.00" },
        }),
      ).toEqual({
        kind: "link",
        target: { type: "expense", id: farther.id },
        via: "number_amount",
      });
    });

    it("flags, and never links, a record without a date", async () => {
      const expense = await seedExpense(dbHolder.current, orgId, {
        supplierInvoiceNumber: "WIN1",
        contactVatNumber: "600000006",
        expenseDate: "2026-03-10",
      });
      const doc = await stored(orgId, stub("600000006", { issueDate: null }));

      expect(await decisionOf(orgId, doc.id)).toMatchObject({
        kind: "review",
        candidates: [{ type: "expense", id: expense.id }],
      });
    });
  });
});

describe("ingestSourceRecord linking", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "match-ingest");
  });

  afterAll(async () => {
    await teardown();
  });

  it("links to the existing expense with vat_number_amount and creates none", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "TPY12",
      contactVatNumber: "123456789",
    });

    const outcome = await ingestSourceRecord(orgId, {
      source: "mydata_received",
      direction: "purchase",
      externalRef: "MARK-LINK-1",
      kind: "invoice",
      counterpartyTaxId: "EL123456789",
      amount: "124.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      documentNumber: "TPY 0012",
    });

    expect(outcome).toMatchObject({ kind: "linked", expenseId: expense.id });
    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, outcome.inboundDocumentId));
    expect(doc.linkMethod).toBe("vat_number_amount");
    expect(doc.matchedExpenseId).toBe(expense.id);
    expect(doc.documentNumberNormalized).toBe("TPY12");
    const all = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(all).toHaveLength(1);
  });

  it("books a new expense and raises a suggestion card without linking to the older one", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: null,
      contactVatNumber: "987654321",
      total: "50.00",
    });

    const outcome = await ingestSourceRecord(orgId, {
      source: "mydata_received",
      direction: "purchase",
      externalRef: "MARK-DUP-1",
      kind: "invoice",
      counterpartyTaxId: "987654321",
      amount: "50.00",
      issueDate: "2026-03-13",
      documentNumber: "B-9",
    });

    expect(outcome.kind).toBe("created");
    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, outcome.inboundDocumentId));
    expect(doc.matchedExpenseId).not.toBeNull();
    expect(doc.matchedExpenseId).not.toBe(expense.id);
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, doc.id));
    expect(flag).toMatchObject({
      kind: "suggested_match",
      expenseId: doc.matchedExpenseId,
      relatedExpenseId: expense.id,
    });
  });
});
