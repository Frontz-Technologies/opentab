import type { SourceBill } from "@/lib/inbox";
import type { Db } from "@opentab/db";
import type { PreparedVatFill } from "@/lib/inbox";
import { vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  documentFlags,
  documents,
  files,
  inboxItems,
  INBOX_ITEM_STATUS,
  organisations,
  users,
  type InboxItem,
} from "@opentab/db/schema";
import { billFromRecord } from "@/lib/inbox/bill-from-record";
import { seedSaleDocument } from "./sale-document-fixtures";
import { testOrg, type createTestDb } from "@opentab/db/test-utils";
import type {
  AfterLink,
  DraftPlan,
  ResolveFlagResult,
  SourceChange,
  SourceRecordInput,
} from "@/lib/inbox";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

export async function seedOrg(db: TestDb, slug: string, countryCode = "GR") {
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode }))
    .returning();
  return org.id;
}

let counter = 0;

/** The `file` row of an item. */
export async function fileOfItem(
  db: TestDb | Db,
  item: { fileId: string | null },
) {
  const [row] = await db.select().from(files).where(eq(files.id, item.fileId!));
  return row;
}

/**
 * The `file` row of an item or attachment: with stored bytes unless `storedAt`
 * is null. The same bytes in one organisation give the same row.
 */
export async function seedFile(
  db: TestDb | Db,
  orgId: string,
  over: Partial<typeof files.$inferInsert> = {},
) {
  counter += 1;
  const sha256 = over.sha256 ?? counter.toString(16).padStart(64, "f");
  const [row] = await db
    .insert(files)
    .values({
      orgId,
      sha256,
      storageKey: `${orgId}/files/seed-${counter}.pdf`,
      mimeType: "application/pdf",
      size: 10,
      originalName: "scan.pdf",
      storedAt: new Date(),
      ...over,
    })
    .onConflictDoUpdate({
      target: [files.orgId, files.sha256],
      set: { lastUsedAt: new Date() },
    })
    .returning();
  return row;
}

/** One stated line, as a provider's fill gives a bill. */
export function statedContent(
  name: string,
  net: string,
  vat: string,
  rate: string,
): PreparedVatFill["content"] {
  return {
    mode: "recorded",
    lines: [
      {
        name,
        quantity: "1",
        unitPrice: net,
        netAmount: net,
        taxes: [
          {
            taxType: "vat",
            categoryCode: Number(rate) > 0 ? "S" : "Z",
            rate,
            baseAmount: net,
            amount: vat,
          },
        ],
      },
    ],
  };
}

/** The country's fill, as it prepares a record whose lines have this total and VAT. */
export function fillOf(total: string, taxAmount: string) {
  const net = (Number(total) - Number(taxAmount)).toFixed(2);
  // A bill refuses VAT at 0%, so the rate is the one the amounts make.
  const rate = ((Number(taxAmount) / Number(net)) * 100).toFixed(2);
  const fill = {
    total,
    taxAmount,
    content: statedContent("Item", net, taxAmount, rate),
  };
  return { prepare: vi.fn(() => fill) };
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
  const { describeExceptions, listExceptions } =
    await import("./inbox-readers");
  const { resolveFlag } = await import("./inbox-writers");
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
  const billId = row?.documentId ?? row?.expenseId;
  if (!expected && billId) {
    const [bill] = await db
      .select({ total: documents.payableTotal, vat: documents.vatTotal })
      .from(documents)
      .where(eq(documents.id, billId));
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
  over: Partial<typeof inboxItems.$inferInsert> = {},
): Promise<InboxItem> {
  counter += 1;
  const [row] = await db
    .insert(inboxItems)
    .values({
      orgId,
      kind: over.direction === "sale" ? "invoice" : "bill",
      source: "mydata_received",
      direction: "purchase",
      externalRef: `ROW-${counter}`,
      // A row on a document is matched, unless the caller says otherwise.
      status: over.documentId
        ? INBOX_ITEM_STATUS.MATCHED
        : INBOX_ITEM_STATUS.UNMATCHED,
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
 * A bill plan with one line that books `total` and `vat` (negative for a
 * supplier credit), from the supplier of `storedRow`.
 */
export async function planFor(
  _db: TestDb,
  orgId: string,
  total: string,
  vat: string,
  opts: {
    trusted?: boolean;
    afterInsert?: DraftPlan["afterInsert"];
    number?: string;
  } = {},
): Promise<DraftPlan> {
  const amount = Math.abs(Number(total)).toFixed(2);
  const tax = Math.abs(Number(vat)).toFixed(2);
  const net = (Number(amount) - Number(tax)).toFixed(2);
  const rate =
    Number(tax) === 0 ? "0.00" : ((Number(tax) / Number(net)) * 100).toFixed(2);
  const document = billFromRecord(
    orgId,
    {
      source: "mydata_received",
      kind: Number(total) < 0 ? "credit_note" : "invoice",
      amount,
      documentNumber: (opts.number ?? "TPY 0012") || null,
      counterpartyName: "Supplier SA",
      counterpartyTaxId: "123456789",
      counterpartyCountry: null,
    },
    {
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      exchangeRate: null,
      contactId: null,
      content: {
        mode: "recorded",
        lines: [
          {
            name: "Item",
            quantity: "1",
            unitPrice: net,
            netAmount: net,
            taxes: [
              {
                taxType: "vat",
                categoryCode: Number(tax) === 0 ? "Z" : "S",
                rate,
                baseAmount: net,
                amount: tax,
              },
            ],
          },
        ],
      },
    },
  );
  return {
    bill: { document },
    trusted: opts.trusted,
    afterInsert: opts.afterInsert,
  };
}

/** `planFor` as a provider reads it: plain data, no supplier named. */
export async function readFor(
  ...args: Parameters<typeof planFor>
): Promise<SourceBill> {
  const { bill } = await planFor(...args);
  return {
    content: bill.document.content!,
    internalNotes: null,
    issueDate: "2026-03-10",
    grossTotal: Math.abs(Number(args[2])).toFixed(2),
    mismatch: false,
    paidOnSpot: false,
    supplier: null,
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
  over: Partial<typeof inboxItems.$inferInsert> = {},
): Promise<InboxItem> {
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
