import type { BillFormValues } from "@/lib/entities";
import { textOrBlank } from "./sale-form-input";
import { toDocumentLines } from "./sale-lines";

/** The form's texts under the names the capabilities use; blank is null. */
function headerOf(form: BillFormValues) {
  return {
    contactId: form.contactId,
    counterpartyName: textOrBlank(form.supplierName),
    counterpartyTaxId: textOrBlank(form.supplierTaxId),
    number: textOrBlank(form.number),
    issueDate: form.issueDate,
    currencyCode: form.currencyCode,
    pricesIncludeTax: form.pricesIncludeTax,
    categoryId: form.categoryId,
    notes: textOrBlank(form.notes),
    internalNotes: textOrBlank(form.internalNotes),
    paidOn: form.paidOn,
  };
}

const filled = <T extends object>(input: T) =>
  Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== null),
  ) as Partial<T>;

/** The input of `create_bill`; `baseCurrency` is the organisation's own currency. */
export function toBillInput(form: BillFormValues, baseCurrency: string) {
  return {
    ...filled(headerOf(form)),
    attemptId: form.attemptId,
    ...(form.fileId && { fileId: form.fileId }),
    ...(form.exchangeRate &&
      form.currencyCode !== baseCurrency && {
        exchangeRate: form.exchangeRate,
      }),
    lines: toDocumentLines(form.lines),
  };
}

/**
 * The fields `update_bill` is sent: only those the person changed since the
 * form was `opened`, so stored cents and the payment stay as they are. Lines go
 * when a line or the tax mode changed. Null when nothing changed.
 */
export function toBillChanges(
  form: BillFormValues,
  opened: BillFormValues,
  baseCurrency: string,
) {
  const before = headerOf(opened);
  const changed = Object.fromEntries(
    Object.entries(headerOf(form)).filter(
      ([key, value]) => before[key as keyof typeof before] !== value,
    ),
  ) as Partial<ReturnType<typeof headerOf>>;
  const rate =
    form.currencyCode !== baseCurrency &&
    (form.exchangeRate !== opened.exchangeRate ||
      form.currencyCode !== opened.currencyCode)
      ? form.exchangeRate
      : undefined;
  const lines = toDocumentLines(form.lines);
  const linesChanged =
    form.pricesIncludeTax !== opened.pricesIncludeTax ||
    JSON.stringify(lines) !== JSON.stringify(toDocumentLines(opened.lines));
  const out = {
    ...changed,
    ...(rate && { exchangeRate: rate }),
    ...(linesChanged && { lines }),
  };
  return Object.keys(out).length > 0 ? out : null;
}
