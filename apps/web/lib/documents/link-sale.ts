import { db } from "@/lib/db";
import { bookedVatAgrees } from "./booked-vat";
import { linkDocumentToInvoice } from "./link";
import { acceptedTotals, cents } from "./match-invoice";
import type { InboundDocument } from "@opentab/db/schema";

/**
 * Links an issued record to the invoice the match found. The match read the
 * invoice before this link, so its total and VAT are checked again under the
 * invoice lock: an edit in between gives `"differs"`, and nothing is linked.
 */
export function linkSale(
  orgId: string,
  row: InboundDocument,
  invoiceId: string,
  method: string,
) {
  return db.transaction((tx) =>
    linkDocumentToInvoice(
      tx,
      orgId,
      row.id,
      invoiceId,
      method,
      (invoice) =>
        acceptedTotals(row).includes(cents(invoice.total)) &&
        bookedVatAgrees(row, invoice),
    ),
  );
}
