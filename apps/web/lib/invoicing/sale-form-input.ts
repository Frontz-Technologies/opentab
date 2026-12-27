import type { SaleFormValues } from "@/lib/entities/sale-form";
import { toDocumentLines } from "./sale-lines";

function textOrBlank(text: string | null | undefined): string | null {
  if (text == null || text.trim() === "") return null;
  return text;
}

/** The input of `create_invoice` for the values of the form; `baseCurrency` is the organisation's own currency. */
export function toSaleInput(form: SaleFormValues, baseCurrency: string) {
  return {
    contactId: form.contactId,
    issueDate: form.issueDate,
    currencyCode: form.currencyCode,
    pricesIncludeTax: form.pricesIncludeTax,
    attemptId: form.attemptId,
    ...(form.dueDate !== undefined && { dueDate: form.dueDate }),
    ...(form.exchangeRate &&
      form.currencyCode !== baseCurrency && {
        exchangeRate: form.exchangeRate,
      }),
    notes: textOrBlank(form.notes),
    terms: textOrBlank(form.terms),
    lines: toDocumentLines(form.lines),
  };
}
