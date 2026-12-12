import { purchaseVatRule } from "./document-policy";
import { toCents, ZERO } from "./money-cents";
import type { ParsedInvoice } from "./types";

/** What a purchase does with its VAT: book it, move it to cost, or flag it for a person. */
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
