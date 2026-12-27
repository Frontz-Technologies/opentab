// Stores an issued myDATA invoice or credit note in `document`: amounts as
// recorded, paid on the spot when the source says so, linked to its source row
// and to the documents it credits, all in one transaction. One function for
// both kinds; the same MARK again finds the stored document and pays nothing
// twice. Nothing here sends anything to the tax authority.

import {
  INBOUND_DOCUMENT_LINK_METHOD,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createDocumentOnce, recordPayment } from "@/lib/books";
import {
  linkDocumentToCreditNote,
  linkDocumentToInvoice,
} from "@/lib/documents";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { clientContactFor } from "./contacts";
import { invoicesOfMarks, linkCredit } from "./credit-links";
import {
  assertEuroOrganisation,
  buildErrorOf,
  invoiceIdempotencyKey,
  isPaidOnSpot,
  plusDays,
} from "./issued-builder";
import { toCents, ZERO } from "./money-cents";
import { BuildError } from "./received-builder";
import { saleDocumentInput } from "./sale-document-input";
import { checkLineTotals } from "./vat-groups";

/** Days from the issue date to the due date: AADE has none. */
const DUE_DAYS = 30;

type SaleKind = "invoice" | "credit_note";
/**
 * Builds the sale as a document. Throws BuildError: totals_mismatch,
 * currency_not_eur, org_currency_not_eur, kept_back_exceeds_total,
 * period_closed, number_conflict, link_failed.
 */
export async function buildSaleDocument(
  db: Db,
  orgId: string,
  row: InboundDocument,
  invoice: ParsedInvoice,
  kind: SaleKind,
): Promise<{ documentId: string }> {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  if (
    kind === "credit_note" &&
    row.currency !== null &&
    row.currency.toUpperCase() !== "EUR"
  ) {
    throw new BuildError("currency_not_eur");
  }
  await assertEuroOrganisation(orgId);
  const contact = await clientContactFor(
    orgId,
    invoice.counterpart,
    row.counterpartyName,
  );
  const issueDate = invoice.invoiceHeader.issueDate;
  const input = saleDocumentInput({
    orgId,
    kind,
    row,
    invoice,
    contactId: contact.id,
    key: invoiceIdempotencyKey(
      orgId,
      row.source,
      row.externalRef ?? "",
      kind === "invoice" ? "mydata-invoice" : "mydata-credit-note",
    ),
    ...(kind === "invoice" ? { dueDate: plusDays(issueDate, DUE_DAYS) } : {}),
  });
  if (!input) throw new BuildError("kept_back_exceeds_total");
  const paid = kind === "invoice" && isPaidOnSpot(invoice);
  try {
    return await db.transaction(async (tx) => {
      const made = await createDocumentOnce(tx, input);
      if (made.created && paid && toCents(made.totals.payableTotal) > ZERO) {
        await recordPayment(tx, {
          orgId,
          direction: "in",
          paidOn: issueDate,
          amount: made.totals.payableTotal,
          currencyCode: "EUR",
          contactId: contact.id,
          allocations: [
            { documentId: made.id, amount: made.totals.payableTotal },
          ],
        });
      }
      if (kind === "credit_note" && made.created) {
        const marks = invoice.invoiceHeader.correlatedInvoices;
        await linkCredit(
          tx,
          orgId,
          {
            id: made.id,
            payableTotal: made.totals.payableTotal,
          },
          await invoicesOfMarks(tx, orgId, row.source, marks),
          new Set(marks).size,
        );
      }
      const link =
        kind === "invoice" ? linkDocumentToInvoice : linkDocumentToCreditNote;
      const linked = await link(
        tx,
        orgId,
        row.id,
        made.id,
        INBOUND_DOCUMENT_LINK_METHOD.NEW,
        undefined,
        [kind],
      );
      if (linked !== "linked") throw new BuildError("link_failed");
      return { documentId: made.id };
    });
  } catch (e) {
    throw buildErrorOf(e);
  }
}
