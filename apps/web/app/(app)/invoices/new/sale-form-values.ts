import type { LineItem } from "@/components/invoicing/line-items-builder";
import type { SaleFormLine, SaleFormValues } from "@/lib/entities";
import {
  VAT_EXEMPTIONS,
  asksExemptionReason,
  lacksExemptionReason,
} from "@/lib/entities";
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

/** The exemption reason stored for a line, or the fixed reverse-charge one; empty when nothing is stored. */
export function exemptionOf(
  item: LineItem,
  choices: Record<string, ExemptionChoice>,
): ExemptionChoice {
  if (item.taxCategory === "reverse_charge") {
    return { reason: "reverseCharge", text: choices[item.id]?.text ?? "" };
  }
  return choices[item.id] ?? { reason: "", text: "" };
}

/** True when the line cannot be issued as it stands, or its reason needs a text that is blank. */
export function exemptionMissing(
  item: LineItem,
  choices: Record<string, ExemptionChoice>,
): boolean {
  if (!asksExemptionReason(item.taxCategory, item.taxRate)) return false;
  const { reason, text } = exemptionOf(item, choices);
  const entry = VAT_EXEMPTIONS.find((e) => e.id === reason);
  return (
    lacksExemptionReason({
      taxType: "vat",
      // a line that asks is saved as exempt or reverse charge
      categoryCode: entry?.categoryCode ?? "E",
      exemptionReasonCode: entry?.code,
      exemptionReasonText: text,
    }) ||
    (reason === "smallBusiness" && text.trim() === "")
  );
}

/** One item turned into the save line: product fields, tax and the exemption reason when it asks for one. */
export function saleFormLines(
  items: LineItem[],
  exemptions: Record<string, ExemptionChoice>,
): SaleFormLine[] {
  return items.map((item) => {
    const asks = asksExemptionReason(item.taxCategory, item.taxRate);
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
      unit: item.unit || null,
      // the builder takes taxCategory from the product's own list
      taxCategory: item.taxCategory as SaleFormLine["taxCategory"],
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
