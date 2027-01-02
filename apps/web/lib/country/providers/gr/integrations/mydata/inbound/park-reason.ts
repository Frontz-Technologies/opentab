import type { InboxCreditParkReason } from "@opentab/db/schema";
import {
  MYDATA_CURRENCY,
  type ParsedInvoice,
} from "@opentab/country-gr/mydata";
import { buildableCreditTypes, purchaseCreditTypes } from "./document-policy";
import { checkLineTotals } from "./vat-groups";
import type { MydataDirection } from "./interpret";

/** Null when the record does not show the cause, e.g. a user-decided type. */
export function creditParkReason(
  invoice: ParsedInvoice,
  direction: MydataDirection,
): InboxCreditParkReason | null {
  try {
    const type = invoice.invoiceHeader.invoiceType;
    const transmitted = direction === "transmitted";
    const purchase = transmitted && purchaseCreditTypes().includes(type);
    if (!purchase && !buildableCreditTypes().includes(type)) return null;
    const currency = invoice.invoiceHeader.currency?.toUpperCase();
    if (!purchase && transmitted && currency && currency !== MYDATA_CURRENCY) {
      return "currency";
    }
    if (invoice.invoiceDetails.length === 0) return null;
    return checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok
      ? null
      : "totals";
  } catch {
    return null;
  }
}
