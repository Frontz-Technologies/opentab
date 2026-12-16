import type { InboundDocument } from "@opentab/db/schema";
import { INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";
import { buildableCreditTypes, purchaseCreditTypes } from "./document-policy";
import { checkLineTotals } from "./vat-groups";
import { payloadAsInvoice } from "./received-builder";

/**
 * Why a stored credit note OpenTab builds (types 5.1, 5.2, 11.4, and the
 * buyer's 13.31 and 14.31) could not be built, judged from the row alone: `currency` when a sales credit note is not
 * in euro, `totals` when its lines do not add up to its summary. `null` when
 * neither is the cause, for example a type left for the user or a purchase in
 * a currency with no rate.
 */
export function creditParkReason(
  row: Pick<InboundDocument, "currency" | "rawPayloadJson" | "source">,
): "currency" | "totals" | null {
  try {
    const p = payloadAsInvoice(row.rawPayloadJson);
    const type = p.invoiceHeader.invoiceType;
    const purchase =
      row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
      purchaseCreditTypes().includes(type);
    if (!purchase && !buildableCreditTypes().includes(type)) return null;
    if (
      !purchase &&
      row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
      row.currency &&
      row.currency.toUpperCase() !== "EUR"
    ) {
      return "currency";
    }
    return checkLineTotals(p.invoiceDetails, p.invoiceSummary).ok
      ? null
      : "totals";
  } catch {
    return null;
  }
}
