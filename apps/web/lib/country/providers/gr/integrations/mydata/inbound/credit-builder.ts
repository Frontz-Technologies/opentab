// Turns one stored issued myDATA credit note (5.1, 5.2, 11.4) into an external
// credit note: a read-only copy that keeps AADE's number and amounts, with one
// item per VAT rate. Nothing here submits, numbers, sends or cancels anything.

import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  CREDIT_NOTE_REASON,
  CREDIT_NOTE_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  creditNoteItems,
  creditNotes,
  inboundDocuments,
  invoices,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { linkDocumentToCreditNote } from "@/lib/documents";
import { clientContactFor } from "./contacts";
import { computeExternalTotals } from "./external-totals";
import {
  addressOf,
  assertEuroOrganisation,
  itemsOf,
  notesOf,
} from "./issued-builder";
import { BuildError } from "./received-builder";
import type { ParsedInvoice } from "./types";
import { checkLineTotals } from "./vat-groups";

/** One key per organisation, source and MARK. */
export function creditNoteIdempotencyKey(
  orgId: string,
  source: string,
  mark: string,
): string {
  return createHash("sha256")
    .update(`${orgId}\nmydata-credit-note\n${source}\n${mark}`)
    .digest("hex");
}

/** The stored external invoice named in `correlatedInvoices`, if any. */
async function correlatedInvoiceId(
  orgId: string,
  source: string,
  invoice: ParsedInvoice,
): Promise<string | null> {
  const marks = invoice.invoiceHeader.correlatedInvoices;
  if (marks.length === 0) return null;
  const [hit] = await db
    .select({ id: invoices.id })
    .from(inboundDocuments)
    .innerJoin(invoices, eq(invoices.id, inboundDocuments.matchedInvoiceId))
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, source),
        inArray(inboundDocuments.externalRef, marks),
        eq(invoices.orgId, orgId),
        eq(invoices.origin, "external"),
      ),
    )
    .limit(1);
  return hit?.id ?? null;
}

/**
 * Creates the external credit note and links the source row to it. The caller
 * has decided that it may be built (a buildable type, no match, not cancelled).
 * Amounts are the document's own, positive, in cents; status is `SENT`.
 *
 * Throws `BuildError("currency_not_eur")` for a document in another
 * currency, `BuildError("totals_mismatch")` when the line sums differ from the
 * document's own net and VAT by more than a cent,
 * `BuildError("number_conflict")` when another credit note took the number
 * meanwhile, and `BuildError("org_currency_not_eur")` for an organisation on
 * another currency.
 */
export async function buildExternalCreditNote(
  orgId: string,
  row: InboundDocument,
  invoice: ParsedInvoice,
): Promise<{ creditNoteId: string }> {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  if (row.currency !== null && row.currency.toUpperCase() !== "EUR") {
    throw new BuildError("currency_not_eur");
  }
  await assertEuroOrganisation(orgId);

  const totals = computeExternalTotals(invoice.invoiceSummary);
  const items = itemsOf(
    invoice,
    (row.documentNumber || "myDATA").slice(0, 255),
  );
  const contact = await clientContactFor(
    orgId,
    invoice.counterpart,
    row.counterpartyName,
  );
  const parentId = await correlatedInvoiceId(orgId, row.source, invoice);
  const issued = new Date(`${invoice.invoiceHeader.issueDate}T00:00:00Z`);
  const key = creditNoteIdempotencyKey(
    orgId,
    row.source,
    row.externalRef ?? "",
  );

  return db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(creditNotes)
      .values({
        orgId,
        contactId: contact.id,
        creditNoteNumber: row.documentNumber?.slice(0, 50) || null,
        invoiceId: parentId,
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: invoice.invoiceHeader.issueDate,
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: totals.subtotal,
        taxAmount: totals.taxAmount,
        total: totals.total,
        usesInclusiveTax: false,
        contactName:
          (row.counterpartyName ?? "").slice(0, 255) || contact.displayName,
        contactVatNumber:
          invoice.counterpart?.vatNumber.slice(0, 50) ?? contact.vatNumber,
        contactAddress: addressOf(invoice.counterpart),
        reason: CREDIT_NOTE_REASON.OTHER,
        notes: notesOf(invoice, totals),
        sentAt: issued,
        importIdempotencyKey: key,
        origin: "external",
      })
      .onConflictDoNothing()
      .returning({ id: creditNotes.id });

    let creditNoteId = inserted?.id;
    if (inserted) {
      await tx.insert(creditNoteItems).values(
        items.map((item, i) => ({
          creditNoteId: inserted.id,
          sortOrder: i,
          quantity: "1",
          ...item,
        })),
      );
    } else {
      // Either this MARK was built before, or another credit note has the number.
      const [existing] = await tx
        .select({ id: creditNotes.id })
        .from(creditNotes)
        .where(
          and(
            eq(creditNotes.orgId, orgId),
            eq(creditNotes.importIdempotencyKey, key),
          ),
        );
      if (!existing) throw new BuildError("number_conflict");
      creditNoteId = existing.id;
    }
    const linked = await linkDocumentToCreditNote(
      tx,
      orgId,
      row.id,
      creditNoteId!,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
    );
    if (!linked) throw new BuildError("link_failed");
    return { creditNoteId: creditNoteId! };
  });
}
