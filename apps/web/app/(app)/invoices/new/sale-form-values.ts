import type { LineItem } from "@/lib/entities";
import type { SaleFormLine, SaleFormValues } from "@/lib/entities";
import {
  VAT_EXEMPTIONS,
  asksExemptionReason,
  lacksExemptionReason,
  soleExemptionOf,
} from "@/lib/books/client";
import { addDaysIso } from "@/lib/iso-date";
import type { ExemptionChoice } from "./sale-exemption-field";

export type SaleFormState = {
  contactId: string;
  issueDate: string;
  /** undefined: the user did not touch it; "": the user cleared it. */
  dueDate: string | undefined;
  currencyCode: string;
  exchangeRate: string;
  pricesIncludeTax: boolean;
  notes: string;
  terms: string;
  items: LineItem[];
  exemptions: Record<string, ExemptionChoice>;
  attemptId: string;
};

/** The due date the form shows: the user's, else the issue date plus the client's payment terms (0 days = the issue date), else none. */
export function saleDueDate(
  issueDate: string,
  dueDate: string | undefined,
  paymentTerms: number | null | undefined,
): string {
  if (dueDate !== undefined) return dueDate;
  if (paymentTerms == null) return "";
  return addDaysIso(issueDate, paymentTerms);
}

/** The exemption reason stored for a line, or the only one its category has; empty when nothing is stored. */
export function exemptionOf(
  item: LineItem,
  choices: Record<string, ExemptionChoice>,
): ExemptionChoice {
  const only = soleExemptionOf(item.categoryCode);
  if (only) return { reason: only.id, text: choices[item.id]?.text ?? "" };
  return choices[item.id] ?? { reason: "", text: "" };
}

/** True when the line cannot be issued as it stands, or its reason needs a text that is blank. */
export function exemptionMissing(
  item: LineItem,
  choices: Record<string, ExemptionChoice>,
): boolean {
  if (!asksExemptionReason(item.categoryCode, item.taxRate)) return false;
  const { reason, text } = exemptionOf(item, choices);
  const entry = VAT_EXEMPTIONS.find((e) => e.id === reason);
  return lacksExemptionReason({
    taxType: "vat",
    // a line that asks is saved as exempt or reverse charge
    categoryCode: entry?.categoryCode ?? "E",
    exemptionReasonCode: entry?.code,
    exemptionReasonText: text,
  });
}

/** One item turned into the save line: product fields, tax and the exemption reason when it asks for one. */
export function saleFormLines(
  items: LineItem[],
  exemptions: Record<string, ExemptionChoice>,
): SaleFormLine[] {
  return items.map((item) => {
    const asks = asksExemptionReason(item.categoryCode, item.taxRate);
    const choice = exemptionOf(item, exemptions);
    const code =
      VAT_EXEMPTIONS.find((entry) => entry.id === choice.reason)?.code ?? null;
    const text = choice.text.trim();
    return {
      productId: item.productId || null,
      name: item.name,
      description: item.description || null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unitCode: (item.unitCode || null) as SaleFormLine["unitCode"],
      // Only a bill has lines without a category; the sale schema refuses "".
      categoryCode: item.categoryCode as SaleFormLine["categoryCode"],
      taxRate: item.taxRate,
      ...(asks && {
        exemptionReasonCode: code,
        exemptionReasonText: text === "" ? null : text,
      }),
    };
  });
}

/** The values of one save. */
export function saleFormValues(
  state: SaleFormState,
  baseCurrency: string,
): SaleFormValues {
  return {
    contactId: state.contactId,
    issueDate: state.issueDate,
    ...(state.dueDate !== undefined && { dueDate: state.dueDate || null }),
    currencyCode: state.currencyCode,
    ...(state.currencyCode !== baseCurrency &&
      state.exchangeRate !== "" && { exchangeRate: state.exchangeRate }),
    pricesIncludeTax: state.pricesIncludeTax,
    notes: state.notes,
    terms: state.terms,
    attemptId: state.attemptId,
    lines: saleFormLines(state.items, state.exemptions),
  };
}

/** The due date is before the issue date (either one may be empty: then it is not). */
export function saleDueBefore(dueDate: string, issueDate: string): boolean {
  return !!dueDate && !!issueDate && dueDate < issueDate;
}

/** A foreign currency has no usable exchange rate yet: it must be above 0, up to 10 digits and 8 decimals. */
export function saleRateMissing(
  rate: string,
  currency: string,
  base: string,
): boolean {
  return (
    currency !== base &&
    !(/^\d{1,10}(\.\d{1,8})?$/.test(rate) && Number(rate) > 0)
  );
}
