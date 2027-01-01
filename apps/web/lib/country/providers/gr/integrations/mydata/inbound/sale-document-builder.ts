// Stores an issued myDATA invoice or credit note in `document`: amounts as
// recorded, paid on the spot when the source says so, linked to its source row
// and to the documents it credits, all in one transaction. One function for
// both kinds; the same MARK again finds the stored document and pays nothing
// twice. Nothing here sends anything to the tax authority.

import { INBOX_ITEM_LINK_METHOD, type InboxItem } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createDocumentOnce, recordAutomaticPayment } from "@/lib/books";
import { sourceContactId } from "@/lib/contacts";
import { linkRowToSaleDocument, companyToday } from "@/lib/inbox";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { linkCredit, parentsOfMarks } from "./credit-links";
import {
  assertEuroOrganisation,
  buildErrorOf,
  invoiceIdempotencyKey,
  isPaidOnSpot,
  plusDays,
} from "./sale-build-helpers";
import { BuildError } from "./received-builder";
import { saleDocumentInput } from "./sale-document-input";
import { checkLineTotals } from "./vat-groups";
import { MYDATA_CURRENCY } from "@opentab/country-gr/mydata";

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
  row: InboxItem,
  invoice: ParsedInvoice,
  kind: SaleKind,
): Promise<{ documentId: string }> {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  if (
    kind === "credit_note" &&
    row.currency !== null &&
    row.currency.toUpperCase() !== MYDATA_CURRENCY
  ) {
    throw new BuildError("currency_not_eur");
  }
  await assertEuroOrganisation(db, orgId);
  const party = invoice.counterpart;
  const contactId = await sourceContactId(
    db,
    orgId,
    "client",
    party?.vatNumber
      ? {
          taxId: party.vatNumber,
          country: party.country,
          name: row.counterpartyName,
        }
      : null,
  );
  const issueDate = invoice.invoiceHeader.issueDate;
  const input = saleDocumentInput({
    orgId,
    kind,
    row,
    invoice,
    contactId,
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
      if (made.created && paid) {
        await recordAutomaticPayment(tx, {
          orgId,
          documentId: made.id,
          paid: { origin: "record", today: await companyToday(tx, orgId) },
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
          await parentsOfMarks(tx, orgId, "credit_note", row.source, marks),
          new Set(marks).size,
        );
      }
      const linked = await linkRowToSaleDocument(tx, orgId, {
        kind,
        rowId: row.id,
        documentId: made.id,
        method: INBOX_ITEM_LINK_METHOD.NEW,
      });
      if (linked !== "linked") throw new BuildError("link_failed");
      return { documentId: made.id };
    });
  } catch (e) {
    throw buildErrorOf(e);
  }
}
