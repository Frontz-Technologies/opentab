// Stores an issued myDATA invoice or credit note: the Greek reading of the
// record, written by the inbox. Nothing here sends anything to the tax authority.

import type { InboxItem } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { writeSourceSale } from "@/lib/inbox";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { buildErrorOf } from "./sale-build-helpers";
import { saleReading } from "./sale-document-input";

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
  kind: "invoice" | "credit_note",
): Promise<{ documentId: string }> {
  const sale = saleReading(row, invoice, kind);
  try {
    return await writeSourceSale(db, orgId, row, sale);
  } catch (e) {
    throw buildErrorOf(e);
  }
}
