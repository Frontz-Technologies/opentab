import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  countryIntegrationSubmissions,
  expenses,
  inboundDocuments,
  invoices,
  contacts,
  INBOUND_DOCUMENT_LINK_METHOD,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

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

import {
  findCanonicalMatch,
  ingestSourceRecord,
  normalizeDocumentNumber,
} from "@/lib/documents";

describe("normalizeDocumentNumber", () => {
  it.each([
    ["TPY 0012", "TPY12"],
    ["TPY12", "TPY12"],
    ["tpy-0012", "TPY12"],
    ["A-001/0002", "A12"],
    ["000", ""],
    ["  ", ""],
    ["INV.2026.0100", "INV2026100"],
  ])("%s -> %s", (raw, expected) => {
    expect(normalizeDocumentNumber(raw)).toBe(expected);
  });

  it("treats zero-padded and plain numbers as equal", () => {
    expect(normalizeDocumentNumber("TPY 0012")).toBe(
      normalizeDocumentNumber("TPY12"),
    );
  });
});

describe("findCanonicalMatch", () => {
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

    const result = await findCanonicalMatch(orgId, doc.id);

    expect(result).toEqual({
      kind: "linked",
      target: { type: "expense", id: expense.id },
      method: INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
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

    expect(await findCanonicalMatch(orgId, viaColumn.id)).toMatchObject({
      kind: "linked",
      target: { id: expense.id },
    });
    expect(
      await findCanonicalMatch(orgId, viaPayloadOnly.id),
    ).not.toMatchObject({ kind: "linked" });
  });

  it("returns amount_mismatch when the total differs, without a link", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "MM5",
      contactVatNumber: "222222222",
    });
    const doc = await stored(orgId, {
      counterpartyTaxId: "222222222",
      documentNumberNormalized: "MM5",
      amount: "130.00",
    });

    expect(await findCanonicalMatch(orgId, doc.id)).toEqual({
      kind: "amount_mismatch",
      target: { type: "expense", id: expense.id },
    });
  });

  it("returns possible_duplicate within 7 days when a number is missing", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: null,
      contactVatNumber: "333333333",
      expenseDate: "2026-03-10",
    });
    const doc = await stored(orgId, {
      counterpartyTaxId: "333333333",
      issueDate: "2026-03-17",
    });

    expect(await findCanonicalMatch(orgId, doc.id)).toEqual({
      kind: "possible_duplicate",
      target: { type: "expense", id: expense.id },
    });
  });

  it("returns none 8 days apart", async () => {
    await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: null,
      contactVatNumber: "444444444",
      expenseDate: "2026-03-10",
    });
    const doc = await stored(orgId, {
      counterpartyTaxId: "444444444",
      issueDate: "2026-03-18",
    });

    expect(await findCanonicalMatch(orgId, doc.id)).toEqual({ kind: "none" });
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

    expect(await findCanonicalMatch(orgId, doc.id)).toEqual({ kind: "none" });
  });

  it("links a transmitted record to an invoice by MARK", async () => {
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
        issueDate: "2026-03-10",
      })
      .returning();
    await dbHolder.current.insert(countryIntegrationSubmissions).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      invoiceId: invoice.id,
      externalId: "400001234567890",
    });
    const doc = await stored(orgId, {
      source: "mydata_transmitted",
      externalRef: "400001234567890",
    });

    expect(await findCanonicalMatch(orgId, doc.id)).toEqual({
      kind: "linked",
      target: { type: "invoice", id: invoice.id },
      method: INBOUND_DOCUMENT_LINK_METHOD.MARK,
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

  it("raises possible_duplicate without linking", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: null,
      contactVatNumber: "987654321",
      total: "50.00",
    });

    const outcome = await ingestSourceRecord(orgId, {
      source: "mydata_received",
      externalRef: "MARK-DUP-1",
      kind: "invoice",
      counterpartyTaxId: "987654321",
      amount: "50.00",
      issueDate: "2026-03-13",
      documentNumber: "B-9",
    });

    expect(outcome.kind).toBe("flagged");
    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, outcome.inboundDocumentId));
    expect(doc.matchedExpenseId).toBeNull();
    expect(expense.id).toBeTruthy();
  });
});
