import type { InboundDocument } from "@opentab/db/schema";
import { INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";
import { buildableCreditTypes, purchaseCreditTypes } from "./document-policy";
import { checkLineTotals } from "./vat-groups";
import { payloadAsInvoice } from "./received-builder";
import { MYDATA_CURRENCY } from "@opentab/country-gr/mydata";

/**
 * Row-only reason a stored credit note cannot be built: currency (a sales
 * credit note not in euro) or totals (lines do not add up to the summary). null
 * when the row does not show the cause, e.g. a type left for the user.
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
      row.currency.toUpperCase() !== MYDATA_CURRENCY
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
