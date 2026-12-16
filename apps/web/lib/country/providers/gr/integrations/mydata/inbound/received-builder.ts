// Turns one stored received myDATA document into an expense: one item per VAT
// group with AADE's own VAT amount, the supplier as a contact, and the link to
// the source row, all in one transaction. A second run for the same MARK finds
// the idempotency key and links the expense that exists, never a second one.

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  contacts,
  EXPENSE_SOURCE,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { FlagBuild } from "@/lib/documents";
import {
  linkDocumentToExpense,
  lockInboundRow,
  raiseAmountMismatch,
} from "@/lib/documents";
import {
  insertDraftExpense,
  matchSupplier,
  negatePreparedExpense,
  prepareDraftExpense,
} from "@/lib/expenses";
import { receivedExpenseExtras } from "./external-totals";
import { fromCents, toCents } from "./money-cents";
import { purchaseSupplierOf } from "./purchase-record";
import { interpretPurchase, type PurchaseReading } from "./interpret";
import type { ParsedInvoice } from "./types";
import { checkLineTotals, groupDetailsByVat } from "./vat-groups";

/** A failure with a short code that is safe to store and show. */
export class BuildError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BuildError";
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** One key per organisation, source and MARK. */
export function expenseIdempotencyKey(
  orgId: string,
  source: string,
  mark: string,
): string {
  return sha256(`${orgId}\nmydata\n${source}\n${mark}`);
}

/**
 * The stored payload is the parsed invoice. It was validated when it was
 * fetched; this only guards the shape the builder reads.
 */
export function payloadAsInvoice(raw: unknown): ParsedInvoice {
  const p = raw as Partial<ParsedInvoice> | null;
  if (
    !p ||
    typeof p !== "object" ||
    !Array.isArray(p.invoiceDetails) ||
    p.invoiceDetails.length === 0 ||
    !p.invoiceSummary ||
    !p.invoiceHeader
  ) {
    throw new BuildError("bad_payload");
  }
  return p as ParsedInvoice;
}

/** The supplier contact for a VAT number: an existing one, or one created once. */
async function supplierContactId(
  orgId: string,
  issuer: ParsedInvoice["issuer"],
  name: string | null,
): Promise<string | null> {
  if (!issuer?.vatNumber) return null;
  const match = await matchSupplier(orgId, issuer.vatNumber, null);
  if (match) return match.contactId;

  const key = sha256(
    `${orgId}\nmydata-contact\n${issuer.country}\n${issuer.vatNumber}`,
  );
  const [created] = await db
    .insert(contacts)
    .values({
      orgId,
      type: "supplier",
      displayName: (name ?? `VAT ${issuer.vatNumber}`).slice(0, 255),
      company: name?.slice(0, 255) ?? null,
      vatNumber: issuer.vatNumber.slice(0, 50),
      countryCode: issuer.country,
      importIdempotencyKey: key,
    })
    .onConflictDoNothing()
    .returning({ id: contacts.id });
  if (created) return created.id;
  const [existing] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(eq(contacts.orgId, orgId), eq(contacts.importIdempotencyKey, key)),
    );
  return existing?.id ?? null;
}

/** How a transmitted purchase is read; null for a received document, booked as sent. */
function purchaseReading(
  row: InboundDocument,
  invoice: ParsedInvoice,
): PurchaseReading | null {
  return row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED
    ? interpretPurchase(invoice)
    : null;
}

/**
 * The expense lines of a received document, one per VAT group with the tax
 * office's own VAT, and the extras of its summary. A purchase of the business
 * whose VAT is not input VAT (`to_cost`) has tax 0 and the VAT in the
 * unit price; a reverse-charge purchase is built from its expense lines only,
 * without the lines that repeat the base for the VAT calculation. Throws
 * `BuildError("totals_mismatch")` when the lines do not add up to the
 * document's own totals.
 */
export function receivedExpenseLines(
  row: InboundDocument,
  invoice: ParsedInvoice,
) {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  const reading = purchaseReading(row, invoice);
  const groups = groupDetailsByVat(
    reading?.expenseLines ?? invoice.invoiceDetails,
  );
  const toCost = reading !== null && reading.treatment !== "book";
  const extras = receivedExpenseExtras(invoice.invoiceSummary);
  // A purchase row not repaired yet still names the business: use the issuer.
  const supplier = purchaseSupplierOf(row);
  const name = supplier ? supplier.name : row.counterpartyName;
  const label = (name || row.documentNumber || "myDATA").slice(0, 255);
  const items = [
    ...groups.map((g, i) => ({
      sortOrder: i,
      name: label,
      description: g.rateKnown ? "" : `VAT category ${g.categoryCode}`,
      quantity: "1",
      unitPrice: toCost ? fromCents(toCents(g.net) + toCents(g.vat)) : g.net,
      taxRate: toCost ? "0.00" : g.taxRate,
      taxAmount: toCost ? "0.00" : g.vat,
    })),
    ...(extras.itemAmount
      ? [
          {
            sortOrder: groups.length,
            name: label,
            description: "Fees, stamp duty and other charges",
            quantity: "1",
            unitPrice: extras.itemAmount,
            taxRate: "0.00",
            taxAmount: "0.00",
          },
        ]
      : []),
  ];
  return { items, extras };
}

/**
 * Creates the expense for a received document and links the source row to it.
 * The caller has already decided that this record may be drafted (a supported
 * currency with a rate, no open flag). A credit note becomes an expense with
 * negative amounts.
 *
 * Throws `BuildError("totals_mismatch")` when the line sums differ from the
 * document's own net and VAT by more than a cent: nothing is guessed.
 * `onBooked` runs in the booking's own transaction, after the link; when it
 * throws, the expense is not booked.
 */
export async function buildReceivedExpense(
  orgId: string,
  row: InboundDocument,
  invoice: ParsedInvoice,
  onBooked?: (tx: Tx) => Promise<void>,
): Promise<{ expenseId: string } | { flagIds: string[] }> {
  if (purchaseReading(row, invoice)?.reviewReason) {
    // A purchase that does not reconcile: nothing is booked, a person decides.
    const raised = await db.transaction((tx) =>
      raiseAmountMismatch(tx, orgId, {
        expenseId: null,
        inboundDocumentId: row.id,
        documentAmount: `${row.kind === "credit_note" ? "-" : ""}${row.amount ?? invoice.invoiceSummary.totalGrossValue}`,
        canonicalAmount: null,
        documentVat: row.bookedVat,
      }),
    );
    return { flagIds: raised.created ? [raised.id] : [] };
  }
  const { items, extras } = receivedExpenseLines(row, invoice);

  const contactId = await supplierContactId(
    orgId,
    invoice.issuer,
    row.counterpartyName,
  );
  const positive = await prepareDraftExpense(orgId, {
    contactId: contactId ?? "",
    expenseDate: row.issueDate ?? invoice.invoiceHeader.issueDate,
    currencyCode: row.currency ?? "EUR",
    usesInclusiveTax: false,
    supplierInvoiceNumber: row.documentNumber ?? "",
    contactName: row.counterpartyName ?? "",
    contactVatNumber: row.counterpartyTaxId ?? "",
    categoryId: "",
    description: "",
    notes: extras.note,
    items,
  });

  // A supplier credit note is an expense with negative amounts.
  const isCredit = row.kind === "credit_note";
  const signed = (amount: string) => (isCredit ? `-${amount}` : amount);
  const prepared = isCredit ? negatePreparedExpense(positive) : positive;

  const key = expenseIdempotencyKey(orgId, row.source, row.externalRef ?? "");
  return db.transaction(async (tx) => {
    // The source row first, then the number: the order of `claimRow` ("Create
    // expense"), so the two paths on one row queue on the row, not each other.
    if (!(await lockInboundRow(tx, orgId, row.id))) {
      throw new BuildError("link_failed");
    }
    const { expense } = await insertDraftExpense(tx, orgId, prepared, {
      source: EXPENSE_SOURCE.MYDATA,
      importIdempotencyKey: key,
    });
    const linked = await linkDocumentToExpense(
      tx,
      orgId,
      row,
      expense.id,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
    );
    if (!linked) throw new BuildError("link_failed");
    if (extras.mismatch) {
      await raiseAmountMismatch(tx, orgId, {
        expenseId: expense.id,
        inboundDocumentId: row.id,
        documentAmount: signed(
          row.amount ?? invoice.invoiceSummary.totalGrossValue,
        ),
        canonicalAmount: expense.total,
        documentVat: row.bookedVat,
        canonicalVat: expense.taxAmount,
      });
    }
    await onBooked?.(tx);
    return { expenseId: expense.id };
  });
}

/**
 * Books a stored received record from its own payload (a flag settled by a
 * person). A payload that cannot be read or lines that do not add up come
 * back `refused` with the reason the person sees; nothing is booked.
 */
export const buildReceivedFromRow: FlagBuild = async (row, onBooked) => {
  try {
    return await buildReceivedExpense(
      row.orgId,
      row,
      payloadAsInvoice(row.rawPayloadJson),
      onBooked,
    );
  } catch (err) {
    if (err instanceof BuildError && err.code === "totals_mismatch") {
      return { refused: "credit_totals" };
    }
    if (err instanceof BuildError && err.code === "bad_payload") {
      return { refused: "incomplete" };
    }
    throw err;
  }
};
