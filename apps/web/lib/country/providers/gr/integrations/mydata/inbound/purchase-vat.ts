import { purchaseVatRule } from "./document-policy";
import { toCents, ZERO } from "./money-cents";
import type { ParsedInvoice } from "./types";

/**
 * What the expense of a transmitted purchase does with the VAT in its payload:
 * `book` it as input VAT, move it into the cost (`gross_to_cost`, tax 0), or
 * `flag` the document for a person (VAT on a reverse-charge type, which the
 * buyer accounts for itself, so nothing is booked).
 */
export type PurchaseVat = "book" | "gross_to_cost" | "flag";

export function purchaseVatTreatment(invoice: ParsedInvoice): PurchaseVat {
  const rule = purchaseVatRule(invoice.invoiceHeader.invoiceType);
  if (rule === "reverse_charge") {
    const carriesVat =
      toCents(invoice.invoiceSummary.totalVatAmount) > ZERO ||
      invoice.invoiceDetails.some((d) => toCents(d.vatAmount) > ZERO);
    return carriesVat ? "flag" : "gross_to_cost";
  }
  if (rule === "issuer_country") {
    return invoice.issuer?.country === "GR" ? "book" : "gross_to_cost";
  }
  return "book";
}
