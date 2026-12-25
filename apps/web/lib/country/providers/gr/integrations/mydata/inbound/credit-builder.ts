import { taxIdText } from "@/lib/contacts";
// Read-only external copy of an issued myDATA credit note (5.1, 5.2, 11.4).
// Keeps AADE's number and amounts, one item per VAT rate; never submits.

import { and, eq, inArray } from "drizzle-orm";
import {
  CREDIT_NOTE_REASON,
  CREDIT_NOTE_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  creditNoteItems,
  creditNotes,
  documents,
  inboundDocuments,
  invoices,
  type InboundDocument,
} from "@opentab/db/schema";
import {
  createDocumentOnce,
  createDocumentLink,
  InvalidLinkError,
} from "@/lib/books";
import { db } from "@/lib/db";
import { linkDocumentToCreditNote } from "@/lib/documents";
import { clientContactFor } from "./contacts";
import { computeExternalTotals } from "./external-totals";
import {
  addressOf,
  assertEuroOrganisation,
  assertNoOpenOwnSend,
  buildErrorOf,
  invoiceIdempotencyKey,
  itemsOf,
  notesOf,
} from "./issued-builder";
import { saleDocumentInput } from "./sale-document-input";
import { BuildError } from "./received-builder";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { checkLineTotals } from "./vat-groups";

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
 * Creates the external credit note and links the source row; status SENT.
 * BuildError: currency_not_eur, org_currency_not_eur, totals_mismatch (sums
 * differ by over a cent), number_conflict (number taken).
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
  const key = invoiceIdempotencyKey(
    orgId,
    row.source,
    row.externalRef ?? "",
    "mydata-credit-note",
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
        contactVatNumber: invoice.counterpart
          ? taxIdText(
              invoice.counterpart.vatNumber,
              invoice.counterpart.country,
              "GR",
            ).slice(0, 50)
          : contact.vatNumber,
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
    if (linked !== "linked") throw new BuildError("link_failed");
    return { creditNoteId: creditNoteId! };
  });
}

/** The stored external invoice document named in `correlatedInvoices`, if any. */
async function correlatedInvoiceDocumentId(
  orgId: string,
  source: string,
  invoice: ParsedInvoice,
): Promise<string | null> {
  const marks = invoice.invoiceHeader.correlatedInvoices;
  if (marks.length === 0) return null;
  const [hit] = await db
    .select({ id: documents.id })
    .from(inboundDocuments)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, inboundDocuments.orgId),
        eq(documents.id, inboundDocuments.documentId),
      ),
    )
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, source),
        inArray(inboundDocuments.externalRef, marks),
        eq(documents.kind, "invoice"),
        eq(documents.issuer, "external"),
      ),
    )
    .limit(1);
  return hit?.id ?? null;
}

/**
 * The credit note in `document`: issued elsewhere, amounts as recorded, linked
 * to the matched invoice (when there is one) and to its source row in one
 * transaction. A refused link leaves the credit note unlinked. Same BuildError
 * codes as the invoice builder, plus currency_not_eur.
 */
export async function buildExternalCreditNoteDocument(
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
  const contact = await clientContactFor(
    orgId,
    invoice.counterpart,
    row.counterpartyName,
  );
  const input = saleDocumentInput({
    orgId,
    kind: "credit_note",
    row,
    invoice,
    contactId: contact.id,
    key: invoiceIdempotencyKey(
      orgId,
      row.source,
      row.externalRef ?? "",
      "mydata-credit-note",
    ),
  });
  if (!input) throw new BuildError("kept_back_exceeds_total");
  const parentId = await correlatedInvoiceDocumentId(
    orgId,
    row.source,
    invoice,
  );
  try {
    return await db.transaction(async (tx) => {
      await assertNoOpenOwnSend(tx, orgId, "credit_note", row.documentNumber);
      const made = await createDocumentOnce(tx, input);
      if (parentId && made.created) {
        try {
          await createDocumentLink(tx, {
            orgId,
            fromDocumentId: made.id,
            toDocumentId: parentId,
            type: "credits",
            amount: made.totals.payableTotal,
          });
        } catch (e) {
          if (!(e instanceof InvalidLinkError)) throw e;
        }
      }
      const linked = await linkDocumentToCreditNote(
        tx,
        orgId,
        row.id,
        made.id,
        INBOUND_DOCUMENT_LINK_METHOD.NEW,
        undefined,
        ["credit_note"],
      );
      if (linked !== "linked") throw new BuildError("link_failed");
      return { creditNoteId: made.id };
    });
  } catch (e) {
    throw buildErrorOf(e);
  }
}
