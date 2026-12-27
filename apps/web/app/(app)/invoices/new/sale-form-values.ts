import type { LineItem } from "@/components/invoicing/line-items-builder";
import type { SaleFormLine, SaleFormValues } from "@/lib/entities";
import { addDaysIso } from "@/lib/iso-date";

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
    lines: state.items.map((item) => ({
      productId: item.productId || null,
      name: item.name,
      description: item.description || null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unit: item.unit || null,
      // the builder takes taxCategory from the product's own list
      taxCategory: item.taxCategory as SaleFormLine["taxCategory"],
      taxRate: item.taxRate,
    })),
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
