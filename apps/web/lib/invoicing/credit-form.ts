import type { CreditFormValues } from "@/lib/entities";
import { textOrBlank, withExemption } from "./sale-form-input";
import { toDocumentLines } from "./sale-lines";

/** What the server takes from the invoice; without `invoiceId` there is no link to a document. */
export type CreditSource = {
  contactId: string;
  currencyCode: string;
  exchangeRate: string;
  pricesIncludeTax: boolean;
  invoiceId?: string;
};

/** The input of `create_credit_note` for the values of the form; `baseCurrency` is the organisation's own currency. */
export function toCreditInput(
  form: CreditFormValues,
  source: CreditSource,
  baseCurrency: string,
) {
  return {
    contactId: source.contactId,
    currencyCode: source.currencyCode,
    pricesIncludeTax: source.pricesIncludeTax,
    ...(source.currencyCode !== baseCurrency && {
      exchangeRate: source.exchangeRate,
    }),
    ...(source.invoiceId && { credits: [{ documentId: source.invoiceId }] }),
    issueDate: form.issueDate,
    reason: form.reason,
    attemptId: form.attemptId,
    reasonNote: textOrBlank(form.reasonNote),
    notes: textOrBlank(form.notes),
    lines: toDocumentLines(form.lines.map(withExemption)),
  };
}
