import { vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  documentFlags,
  documents,
  expenses,
  expenseItems,
  inboundDocuments,
  organisations,
  users,
  type InboundDocument,
} from "@opentab/db/schema";
import {
  negatePreparedExpense,
  prepareDraftExpense,
  prepareLineReplacement,
} from "@/lib/expenses";
import { seedSaleDocument } from "./sale-document-fixtures";
import type { createTestDb } from "@opentab/db/test-utils";
import type {
  AfterLink,
  DraftPlan,
  ResolveFlagResult,
  SourceChange,
  SourceRecordInput,
} from "@/lib/documents";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

export async function seedOrg(db: TestDb, slug: string, countryCode = "GR") {
  const [org] = await db
    .insert(organisations)
    .values({ name: slug, slug, countryCode })
    .returning();
  return org.id;
}

let counter = 0;

/** The country's fill, as it prepares a record whose lines have this total and VAT. */
export function fillOf(total: string, taxAmount: string) {
  const net = (Number(total) - Number(taxAmount)).toFixed(2);
  const fill = {
    total,
    taxAmount,
    replacement: prepareLineReplacement([
      {
        sortOrder: 0,
        name: "Item",
        quantity: "1",
        unitPrice: net,
        taxRate: "0",
        taxAmount,
      },
    ]),
    apply: vi.fn(),
  };
  return Object.assign(vi.fn(), { prepare: () => fill });
}

/** A valid received record; override only what a test cares about. */
export function sourceRecord(
  overrides: Partial<SourceRecordInput> = {},
): SourceRecordInput {
  counter += 1;
  return {
    source: "mydata_received",
    direction: "purchase",
    externalRef: `MARK-${counter}`,
    kind: "invoice",
    counterpartyTaxId: "EL123456789",
    counterpartyName: "Supplier SA",
    amount: "124.00",
    currency: "EUR",
    issueDate: "2026-03-10",
    documentNumber: "TPY 0012",
    ...overrides,
  };
}

/** An expense with one item, as a user would have entered it. */
export async function seedExpense(
  db: TestDb,
  orgId: string,
  overrides: Partial<typeof expenses.$inferInsert> & { taxRate?: string } = {},
) {
  const { taxRate = "24.00", ...rest } = overrides;
  counter += 1;
  const [expense] = await db
    .insert(expenses)
    .values({
      orgId,
      expenseNumber: `EXP-T${counter}`,
      expenseDate: "2026-03-10",
      total: "124.00",
      subtotal: "100.00",
      taxAmount: "24.00",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "TPY12",
      ...rest,
    })
    .returning();
  await db.insert(expenseItems).values({
    expenseId: expense.id,
    name: "Item",
    unitPrice: "100.00",
    taxRate,
    taxAmount: "24.00",
    lineTotal: "124.00",
  });
  return expense;
}

/**
 * "Use myDATA values" as the confirm card sends it: the amounts the card shows
 * for the flag, or the expense's own when the card would hide the button.
 */
export async function resolveWithShownAmounts(
  db: TestDb,
  orgId: string,
  flagId: string,
  afterLink?: AfterLink,
): Promise<ResolveFlagResult> {
  const { describeExceptions, listExceptions, resolveFlag } =
    await import("@/lib/documents");
  await db
    .insert(users)
    .values({
      id: "use-source-user",
      email: "use-source@example.test",
      name: "U",
    })
    .onConflictDoNothing();

  const rows = (await listExceptions(orgId)).filter((r) => r.flagId === flagId);
  const [row] = await describeExceptions(orgId, rows, afterLink);
  let expected: SourceChange | null = row?.sourceChange ?? null;
  if (!expected && row?.expenseId) {
    const [expense] = await db
      .select({ total: expenses.total, taxAmount: expenses.taxAmount })
      .from(expenses)
      .where(eq(expenses.id, row.expenseId));
    expected = {
      expenseTotal: expense.total,
      expenseVat: expense.taxAmount,
      recordTotal: expense.total,
      recordVat: expense.taxAmount,
    };
  }
  if (!expected && row?.documentId) {
    const [bill] = await db
      .select({ total: documents.payableTotal, vat: documents.vatTotal })
      .from(documents)
      .where(eq(documents.id, row.documentId));
    expected = {
      expenseTotal: bill.total,
      expenseVat: bill.vat,
      recordTotal: bill.total,
      recordVat: bill.vat,
    };
  }
  return resolveFlag(orgId, flagId, "use_source", afterLink, {
    userId: "use-source-user",
    expected: expected ?? undefined,
  });
}

/**
 * Unmatched purchase record, no flag: supplier EL123456789, "TPY 0012",
 * 2026-03-10, EUR 124.00 with VAT 24.00. Override what a test cares about.
 */
export async function storedRow(
  db: TestDb,
  orgId: string,
  over: Partial<typeof inboundDocuments.$inferInsert> = {},
): Promise<InboundDocument> {
  counter += 1;
  const [row] = await db
    .insert(inboundDocuments)
    .values({
      orgId,
      countryCode: "GR",
      kind: "invoice",
      source: "mydata_received",
      direction: "purchase",
      externalRef: `ROW-${counter}`,
      counterpartyTaxId: "123456789",
      counterpartyName: "Supplier SA",
      amount: "124.00",
      bookedVat: "24.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      documentNumber: "TPY 0012",
      documentNumberNormalized: "TPY12",
      ...over,
    })
    .returning();
  return row;
}

/**
 * A plan with one line that books `total` and `vat` (negative for a credit
 * note). Needs `vi.mock("@/lib/fx")` in the test file.
 */
export async function planFor(
  db: TestDb,
  orgId: string,
  total: string,
  vat: string,
  opts: {
    trusted?: boolean;
    afterInsert?: DraftPlan["afterInsert"];
    number?: string;
  } = {},
): Promise<DraftPlan> {
  const abs = (v: string) => Math.abs(Number(v));
  const net = abs(total) - abs(vat);
  const positive = await prepareDraftExpense(db, orgId, {
    contactId: "",
    expenseDate: "2026-03-10",
    currencyCode: "EUR",
    usesInclusiveTax: false,
    supplierInvoiceNumber: opts.number ?? "TPY 0012",
    contactName: "Supplier SA",
    contactVatNumber: "123456789",
    categoryId: "",
    description: "",
    notes: "",
    items: [
      {
        sortOrder: 0,
        name: "Item",
        description: "",
        quantity: "1",
        unitPrice: net.toFixed(2),
        taxRate: net === 0 ? "0.00" : ((abs(vat) / net) * 100).toFixed(2),
        taxAmount: abs(vat).toFixed(2),
      },
    ],
  });
  return {
    prepared: Number(total) < 0 ? negatePreparedExpense(positive) : positive,
    trusted: opts.trusted,
    afterInsert: opts.afterInsert,
  };
}

type SaleOverrides = Partial<Omit<typeof documents.$inferInsert, "kind">> & {
  /** Total with VAT; the net and payable totals follow it. */
  total?: string;
  vat?: string;
};

async function seedSale(
  db: TestDb,
  orgId: string,
  kind: "invoice" | "credit_note",
  { total = "124.00", vat = "24.00", ...over }: SaleOverrides,
) {
  const net = (Number(total) - Number(vat)).toFixed(2);
  const id = await seedSaleDocument(db, orgId, {
    kind,
    lineNetTotal: net,
    taxExclusiveTotal: net,
    vatTotal: vat,
    taxInclusiveTotal: total,
    payableTotal: total,
    ...over,
  });
  const [row] = await db.select().from(documents).where(eq(documents.id, id));
  return row;
}

/**
 * An invoice of the org: client tax ID 987654321, number "A 0040",
 * 2026-03-10, EUR, total 124.00 with VAT 24.00, issued.
 */
export const seedInvoice = (
  db: TestDb,
  orgId: string,
  over: SaleOverrides = {},
) => seedSale(db, orgId, "invoice", over);

/** A credit note with the same defaults as `seedInvoice`. */
export const seedCreditNote = (
  db: TestDb,
  orgId: string,
  over: SaleOverrides = {},
) => seedSale(db, orgId, "credit_note", over);

/**
 * Unmatched mydata_transmitted sale, client 987654321, number "A 0040"
 * (normalised A40, bare 0040), 2026-03-10, EUR 124.00 with VAT 24.00, own UID
 * and MARK. Override what a test cares about.
 */
export async function saleRow(
  db: TestDb,
  orgId: string,
  over: Partial<typeof inboundDocuments.$inferInsert> = {},
): Promise<InboundDocument> {
  counter += 1;
  return storedRow(db, orgId, {
    source: "mydata_transmitted",
    direction: "sale",
    externalRef: `4000000000${counter}`,
    sourceUid: `UID-S${counter}`,
    counterpartyTaxId: "987654321",
    counterpartyName: "Fictional Client",
    documentNumber: "A 0040",
    documentNumberNormalized: "A40",
    bareNumber: "0040",
    withheldAmount: "0.00",
    ...over,
  });
}

/** An open flag of `kind` on `row`, with whatever targets and detail `over` gives. */
export async function seedFlag(
  db: TestDb,
  orgId: string,
  over: Partial<typeof documentFlags.$inferInsert> = {},
) {
  const [row] = await db
    .insert(documentFlags)
    .values({ orgId, kind: "number_conflict", ...over })
    .returning();
  return row;
}
