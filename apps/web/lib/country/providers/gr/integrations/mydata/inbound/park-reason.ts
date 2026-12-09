import type { InboundDocument } from "@opentab/db/schema";
import { checkLineTotals } from "./vat-groups";
import { payloadAsInvoice } from "./received-builder";

/**
 * Why a stored credit note could not be built, judged from the row alone:
 * `currency` when it is not in euro, `totals` when its lines do not add up to
 * its summary. `null` when neither is the cause.
 */
export function creditParkReason(
  row: Pick<InboundDocument, "currency" | "rawPayloadJson">,
): "currency" | "totals" | null {
  if (row.currency && row.currency.toUpperCase() !== "EUR") return "currency";
  try {
    const p = payloadAsInvoice(row.rawPayloadJson);
    return checkLineTotals(p.invoiceDetails, p.invoiceSummary).ok
      ? null
      : "totals";
  } catch {
    return null;
  }
}
