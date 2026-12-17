import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  seedExpense,
  seedOrg,
  sourceRecord,
} from "./helpers/documents-fixtures";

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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: <T>(_orgId: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

import {
  createExpenseFromSourceRecord,
  describeExceptions,
  ingestSourceRecord,
} from "@/lib/documents";
import { claimDraftAndLink } from "@/lib/documents/claim";
import { normalizeSupplierName } from "@/lib/documents/normalize-number";
import { normalizeDocumentNumber } from "@/lib/documents/normalize-number";

const BUSINESS = { name: "Fictional Business Ltd", vatNumber: "088888888" };

function payload(
  invoiceType: string,
  issuer: { name: string; vatNumber?: string },
) {
  return {
    invoiceHeader: { invoiceType, issueDate: "2026-03-10" },
    issuer,
    counterpart: BUSINESS,
    invoiceDetails: [{ lineNumber: 1 }],
    invoiceSummary: { totalGrossValue: "124.00" },
  };
}

describe("a transmitted purchase record becomes an expense by hand", () => {
  let teardown: () => Promise<void>;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  // Stored like the mapper stores it: a purchase names its issuer as the
  // counterparty and has the purchase direction; a sale keeps the counterpart.
  const PURCHASE_TYPES = [
    "13.1",
    "13.31",
    "14.1",
    "14.2",
    "14.30",
    "14.31",
    "16.1",
  ];
  async function seedTransmitted(
    orgId: string,
    invoiceType: string,
    issuer: { name: string; vatNumber?: string } = {
      name: "Fictional Supplies Ltd",
      vatNumber: "099999999",
    },
    overrides: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) {
    counter += 1;
    const purchase = PURCHASE_TYPES.includes(invoiceType);
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind: invoiceType.endsWith(".31") ? "credit_note" : "invoice",
        source: "mydata_transmitted",
        direction: purchase ? "purchase" : "sale",
        externalRef: `PUR-${counter}`,
        counterpartyTaxId: purchase
          ? (issuer.vatNumber ?? null)
          : BUSINESS.vatNumber,
        counterpartyName: purchase ? issuer.name : BUSINESS.name,
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "BILL 77",
        documentNumberNormalized: normalizeDocumentNumber("BILL 77"),
        rawPayloadJson: payload(invoiceType, issuer),
        ...overrides,
      })
      .returning();
    return row;
  }

  const expensesOf = (orgId: string) =>
    dbHolder.current.select().from(expenses).where(eq(expenses.orgId, orgId));
  const flagsOf = (orgId: string) =>
    dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));

  it.each(["13.1", "14.1", "14.2", "14.30", "16.1"])(
    "drafts a %s with the issuer as supplier",
    async (type) => {
      const org = await seedOrg(dbHolder.current, `pur-ok-${type}`);
      const row = await seedTransmitted(org, type);

      const result = await createExpenseFromSourceRecord(org, row.id);

      expect(result.kind).toBe("created");
      const [expense] = await expensesOf(org);
      expect(expense).toMatchObject({
        contactName: "Fictional Supplies Ltd",
        contactVatNumber: "099999999",
        source: "mydata",
      });
      const [stored] = await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, row.id));
      expect(stored.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    },
  );

  it("builds a 13.x with no issuer VAT number from the name only", async () => {
    const org = await seedOrg(dbHolder.current, "pur-no-vat");
    const row = await seedTransmitted(org, "13.1", {
      name: "Fictional Corner Shop",
    });

    expect((await createExpenseFromSourceRecord(org, row.id)).kind).toBe(
      "created",
    );
    const [expense] = await expensesOf(org);
    expect(expense.contactName).toBe("Fictional Corner Shop");
    expect(expense.contactVatNumber ?? "").toBe("");
    expect(expense.contactId ?? null).toBeNull();
  });

  it.each(["1.1", "2.1", "11.1"])(
    "still refuses a transmitted %s as issued",
    async (type) => {
      const org = await seedOrg(dbHolder.current, `pur-sale-${type}`);
      const row = await seedTransmitted(org, type);

      expect(await createExpenseFromSourceRecord(org, row.id)).toEqual({
        kind: "unsupported",
        reason: "issued",
      });
      expect(await expensesOf(org)).toHaveLength(0);
    },
  );

  it.each(["14.5", "15.1"])("leaves %s alone, as issued", async (type) => {
    const org = await seedOrg(dbHolder.current, `pur-left-${type}`);
    const row = await seedTransmitted(org, type);
    expect(await createExpenseFromSourceRecord(org, row.id)).toEqual({
      kind: "unsupported",
      reason: "issued",
    });
  });

  it("refuses a buyer's credit note: no button for it", async () => {
    const org = await seedOrg(dbHolder.current, "pur-credit");
    const row = await seedTransmitted(org, "14.31");
    expect(await createExpenseFromSourceRecord(org, row.id)).toEqual({
      kind: "unsupported",
      reason: "credit_note",
    });
  });

  it("flags, and drafts nothing, for the same bill typed in with no VAT number", async () => {
    const org = await seedOrg(dbHolder.current, "pur-same-bill");
    const typed = await seedExpense(dbHolder.current, org, {
      contactVatNumber: null,
      contactName: "Someone Else",
      supplierInvoiceNumber: "BILL77",
    });
    const row = await seedTransmitted(org, "14.2");

    const result = await createExpenseFromSourceRecord(org, row.id);

    expect(result).toEqual({ kind: "unsupported", reason: "duplicate_found" });
    expect(await expensesOf(org)).toHaveLength(1);
    const [flag] = await flagsOf(org);
    expect(flag).toMatchObject({
      kind: "possible_duplicate",
      expenseId: typed.id,
    });
  });

  it("flags a mailbox USD expense of the same supplier within a week", async () => {
    const org = await seedOrg(dbHolder.current, "pur-usd");
    await seedExpense(dbHolder.current, org, {
      contactName: "Fictional Supplies Ltd",
      contactVatNumber: null,
      supplierInvoiceNumber: "",
      currencyCode: "USD",
      total: "150.00",
      expenseDate: "2026-03-13",
      source: "mailbox",
    });
    const row = await seedTransmitted(org, "14.2");

    expect(await createExpenseFromSourceRecord(org, row.id)).toEqual({
      kind: "unsupported",
      reason: "duplicate_found",
    });
    expect(await expensesOf(org)).toHaveLength(1);
    expect(await flagsOf(org)).toHaveLength(1);
  });

  it("books a second bill of the same VAT number with another number and total, with no flag", async () => {
    const org = await seedOrg(dbHolder.current, "pur-vat");
    await seedExpense(dbHolder.current, org, {
      contactName: "Trading Name",
      contactVatNumber: "099999999",
      supplierInvoiceNumber: "OTHER1",
      total: "9.00",
      expenseDate: "2026-03-05",
    });
    const row = await seedTransmitted(org, "14.2");

    expect((await createExpenseFromSourceRecord(org, row.id)).kind).toBe(
      "created",
    );
    expect(await expensesOf(org)).toHaveLength(2);
    expect(await flagsOf(org)).toHaveLength(0);
  });

  it("drafts when the same supplier's expense is more than a week away, or another organisation's", async () => {
    const org = await seedOrg(dbHolder.current, "pur-far");
    const other = await seedOrg(dbHolder.current, "pur-far-other");
    await seedExpense(dbHolder.current, org, {
      contactName: "Fictional Supplies Ltd",
      contactVatNumber: null,
      supplierInvoiceNumber: "",
      expenseDate: "2026-03-01",
    });
    await seedExpense(dbHolder.current, other, {
      contactName: "Fictional Supplies Ltd",
      contactVatNumber: null,
      supplierInvoiceNumber: "",
    });
    const row = await seedTransmitted(org, "14.2");

    expect((await createExpenseFromSourceRecord(org, row.id)).kind).toBe(
      "created",
    );
    expect(await flagsOf(org)).toHaveLength(0);
  });

  it("links to an expense with the issuer's VAT number, same number and total", async () => {
    const org = await seedOrg(dbHolder.current, "pur-exact");
    const typed = await seedExpense(dbHolder.current, org, {
      contactVatNumber: "099999999",
      supplierInvoiceNumber: "BILL77",
    });
    const row = await seedTransmitted(org, "14.2");

    expect(await createExpenseFromSourceRecord(org, row.id)).toEqual({
      kind: "exists",
      expenseId: typed.id,
    });
    expect(await expensesOf(org)).toHaveLength(1);
    expect(await flagsOf(org)).toHaveLength(0);
  });

  it("the sync links an exact match and leaves another bill of the supplier alone", async () => {
    const org = await seedOrg(dbHolder.current, "pur-ingest");
    const exact = await seedExpense(dbHolder.current, org, {
      contactVatNumber: "099999999",
      supplierInvoiceNumber: "BILL77",
    });
    const record = (ref: string, number: string, vat: string) => ({
      ...sourceRecord({
        source: "mydata_transmitted",
        externalRef: ref,
        counterpartyTaxId: vat,
        counterpartyName: "Fictional Supplies Ltd",
        documentNumber: number,
      }),
      rawPayload: payload("14.2", {
        name: "Fictional Supplies Ltd",
        vatNumber: vat,
      }),
    });

    const linked = await ingestSourceRecord(
      org,
      record("ING-1", "BILL 77", "099999999"),
      { manualOnly: true },
    );
    expect(linked).toMatchObject({ kind: "linked", expenseId: exact.id });

    const other = await ingestSourceRecord(
      org,
      record("ING-2", "BILL 99", "099999999"),
      { manualOnly: true },
    );
    expect(other.kind).toBe("unmatched");
    expect(await flagsOf(org)).toHaveLength(0);
    expect(await expensesOf(org)).toHaveLength(1);
  });

  it("the to-do list names the issuer and offers the button for a purchase, not for a sale", async () => {
    const org = await seedOrg(dbHolder.current, "pur-todo");
    const purchase = await seedTransmitted(org, "14.2");
    const sale = await seedTransmitted(org, "1.1");
    const rows = [purchase, sale].map((d) => ({
      id: d.id,
      inboundDocumentId: d.id,
      expenseId: null,
      invoiceId: null,
    })) as unknown as Parameters<typeof describeExceptions>[1];

    const [p, s] = await describeExceptions(org, rows);

    expect(p).toMatchObject({
      counterparty: "Fictional Supplies Ltd",
      draftBlockedBy: null,
    });
    expect(s).toMatchObject({
      counterparty: BUSINESS.name,
      draftBlockedBy: "issued",
    });
  });

  it("still flags when more than 500 other expenses are closer in date", async () => {
    const org = await seedOrg(dbHolder.current, "pur-many");
    await seedExpense(dbHolder.current, org, {
      contactName: "Fictional Supplies Ltd",
      contactVatNumber: null,
      supplierInvoiceNumber: "",
      expenseDate: "2026-03-16",
    });
    await dbHolder.current.insert(expenses).values(
      Array.from({ length: 510 }, (_, i) => ({
        orgId: org,
        expenseNumber: `EXP-MANY-${i}`,
        expenseDate: "2026-03-10",
        total: "5.00",
        subtotal: "5.00",
        taxAmount: "0.00",
        contactName: `Other ${i}`,
      })),
    );
    const row = await seedTransmitted(org, "14.2");

    expect(await createExpenseFromSourceRecord(org, row.id)).toEqual({
      kind: "unsupported",
      reason: "duplicate_found",
    });
  });

  it("refuses to claim a transmitted sale as an expense", async () => {
    const org = await seedOrg(dbHolder.current, "pur-claim-guard");
    const sale = await seedTransmitted(org, "1.1");

    await expect(
      dbHolder.current.transaction((tx) =>
        claimDraftAndLink(tx as never, org, sale, {} as never, "new"),
      ),
    ).rejects.toThrow("transmitted sale");
    const [stored] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, sale.id));
    expect(stored.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });

  it.each([
    ["Hellas Foods S.A.", "Hellas Foods SA"],
    ["Ελληνικά Προϊόντα Α.Ε.", "ΕΛΛΗΝΙΚΑ ΠΡΟΪΟΝΤΑ ΑΕ"],
    ["Ε.Π.Ε. Δείγμα", "ΕΠΕ ΔΕΙΓΜΑ"],
    ["Fictional I.K.E.", "fictional IKE"],
    ["Joe's Shop", "Joes Shop"],
    ["Fictional - Supplies, Ltd", "Fictional Supplies Ltd"],
  ])("treats %s and %s as the same supplier name", (a, b) => {
    expect(normalizeSupplierName(a)).toBe(normalizeSupplierName(b));
  });

  it("does not merge words that a space or a letter separates", () => {
    expect(normalizeSupplierName("A B")).not.toBe(normalizeSupplierName("AB"));
    expect(normalizeSupplierName("Fictional Supplies")).not.toBe(
      normalizeSupplierName("Fictional Supply"),
    );
  });

  it("flags a same-supplier expense whose name differs only by dots", async () => {
    const org = await seedOrg(dbHolder.current, "pur-dots");
    await seedExpense(dbHolder.current, org, {
      contactName: "Fictional Supplies S.A.",
      contactVatNumber: null,
      supplierInvoiceNumber: "",
    });
    const row = await seedTransmitted(org, "14.2", {
      name: "FICTIONAL SUPPLIES SA",
    });
    expect(await createExpenseFromSourceRecord(org, row.id)).toEqual({
      kind: "unsupported",
      reason: "duplicate_found",
    });
    // The second click finds the open flag: the old message.
    expect(await createExpenseFromSourceRecord(org, row.id)).toEqual({
      kind: "unsupported",
      reason: "flagged",
    });
  });

  it("another organisation's id gives not_found", async () => {
    const org = await seedOrg(dbHolder.current, "pur-own");
    const other = await seedOrg(dbHolder.current, "pur-foreign");
    const row = await seedTransmitted(org, "14.2");
    expect(await createExpenseFromSourceRecord(other, row.id)).toEqual({
      kind: "not_found",
    });
  });
});
