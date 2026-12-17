// Turns one stored received myDATA document into an expense: one item per VAT
// group with AADE's own VAT amount, the supplier as a contact, and the link to
// the source row. `prepareReceived` reads and computes without writing;
// `buildReceivedExpense` inserts and links in one transaction. The expense is
// keyed by the record's UID (`draftKeyFor`), so a second MARK of one document,
// or a second run, links the expense that exists and never makes another.

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  contacts,
  EXPENSE_SOURCE,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  draftKeyFor,
  isDraftFor,
  sameMoney,
  linkDocumentToExpense,
  lockInboundRow,
  raiseAmountMismatch,
  type DraftPlan,
  type FlagBuild,
  type NotDraftableReason,
} from "@/lib/documents";
import {
  insertDraftExpense,
  lockExpense,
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
 * Reads and computes everything the expense of a received document needs,
 * before any write: lines, supplier contact, FX. Returns null for a record
 * that needs a person (a review reason): nothing is booked. The expense books
 * the VAT the document states, so the link skips the VAT agreement check
 * (`trusted`); a summary that does not add up raises an amount-mismatch flag in
 * the insert transaction. A credit note becomes an expense with negative amounts.
 *
 * Throws `BuildError("totals_mismatch")` when the line sums differ from the
 * document's own net and VAT by more than a cent: nothing is guessed.
 */
export async function prepareReceived(
  orgId: string,
  row: InboundDocument,
  invoice: ParsedInvoice,
): Promise<DraftPlan | null> {
  if (row.reviewReason) return null;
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

  const prepared =
    row.kind === "credit_note" ? negatePreparedExpense(positive) : positive;
  return {
    prepared,
    trusted: true,
    afterInsert: extras.mismatch
      ? async (tx, expense) => {
          await raiseAmountMismatch(tx, orgId, {
            expenseId: expense.id,
            inboundDocumentId: row.id,
            documentAmount:
              row.amount ?? invoice.invoiceSummary.totalGrossValue,
            canonicalAmount: expense.total,
            documentVat: row.bookedVat,
            canonicalVat: expense.taxAmount,
          });
        }
      : undefined,
  };
}

/**
 * Creates the expense for a received document and links the source row to it.
 * The caller has already decided that this record may be drafted (a supported
 * currency with a rate, no open flag). If another record of the same UID
 * booked the expense, it is linked instead (`replayed: true`). When its total,
 * currency or VAT differs, it flags the row and links nothing. A row no longer
 * unmatched throws `link_failed`.
 * `onBooked` runs in the booking's own transaction, after the link (a new
 * expense or a replay); when it throws, nothing is booked. `own` books under
 * the record's own key, so a UID sibling's expense is never replayed: a
 * person has said this is no duplicate.
 */
export async function buildReceivedExpense(
  orgId: string,
  row: InboundDocument,
  invoice: ParsedInvoice,
  onBooked?: (tx: Tx) => Promise<void>,
  opts: { own?: boolean } = {},
): Promise<{ expenseId: string; replayed?: boolean } | { flagIds: string[] }> {
  // The gate flags a record with a review reason before anything is built.
  const plan = await prepareReceived(orgId, row, invoice);
  if (!plan) throw new BuildError("needs_review");
  return db.transaction(async (tx) => {
    // The source row first, then the number: the order of `claimRow` ("Create
    // expense"), so the two paths on one row queue on the row, not each other.
    if (!(await lockInboundRow(tx, orgId, row.id))) {
      throw new BuildError("link_failed");
    }
    const { expense, created } = await insertDraftExpense(
      tx,
      orgId,
      plan.prepared,
      {
        source: EXPENSE_SOURCE.MYDATA,
        importIdempotencyKey: draftKeyFor(row, { own: opts.own }),
      },
    );
    // The key was taken: another record of one UID booked this expense. It
    // is the same document only when its total, currency and VAT agree (read
    // under the expense lock); else a person decides.
    if (!created) {
      const booked = await lockExpense(tx, orgId, expense.id);
      if (!booked) throw new BuildError("link_failed");
      const { total, taxAmount } = plan.prepared.totals;
      const agrees =
        isDraftFor(booked, {
          amount: total,
          currency: plan.prepared.currencyCode,
        }) && sameMoney(booked.taxAmount, taxAmount);
      if (!agrees) {
        // Flag only a row that is still unmatched; one a person ignored or
        // another path linked meanwhile fails with `link_failed`.
        if (
          !(await lockInboundRow(tx, orgId, row.id, {
            status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
          }))
        ) {
          throw new BuildError("link_failed");
        }
        const flag = await raiseAmountMismatch(tx, orgId, {
          expenseId: expense.id,
          inboundDocumentId: row.id,
          documentAmount: row.amount ?? invoice.invoiceSummary.totalGrossValue,
          canonicalAmount: booked.total,
          documentVat: row.bookedVat,
          canonicalVat: booked.taxAmount,
        });
        return { flagIds: [flag.id] };
      }
    }
    const linked = await linkDocumentToExpense(
      tx,
      orgId,
      row,
      expense.id,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
    );
    if (!linked) throw new BuildError("link_failed");
    if (created) await plan.afterInsert?.(tx, expense);
    await onBooked?.(tx);
    return created
      ? { expenseId: expense.id }
      : { expenseId: expense.id, replayed: true };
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
      { own: true },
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

/**
 * Plans a stored received record from its own payload (a flag settled by a
 * person), for the same write as a sync. A payload that cannot be read or lines
 * that do not add up come back `refused` with the reason the person sees;
 * nothing is booked.
 */
export async function prepareReceivedFromRow(
  row: InboundDocument,
): Promise<DraftPlan | { refused: NotDraftableReason }> {
  try {
    const plan = await prepareReceived(
      row.orgId,
      row,
      payloadAsInvoice(row.rawPayloadJson),
    );
    return plan ?? { refused: "source_review" };
  } catch (err) {
    if (err instanceof BuildError && err.code === "totals_mismatch") {
      return { refused: "credit_totals" };
    }
    if (err instanceof BuildError && err.code === "bad_payload") {
      return { refused: "incomplete" };
    }
    throw err;
  }
}
