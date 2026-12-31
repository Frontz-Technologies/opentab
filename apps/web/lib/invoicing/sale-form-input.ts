import type { z } from "zod";
import {
  AMOUNT_TOO_LARGE_MESSAGE,
  asksExemptionReason,
  type QuoteFormValues,
  type SaleFormLine,
  type SaleFormValues,
} from "@/lib/entities";
import { saleErrorKey } from "./sale-error-key";
import { toDocumentLines } from "./sale-lines";

export function textOrBlank(text: string | null | undefined): string | null {
  if (text == null || text.trim() === "") return null;
  return text;
}

/** A rate typed as 0 on any line but a zero rated or reverse charge product is an exemption that needs its reason. */
export function withExemption(line: SaleFormLine): SaleFormLine {
  return asksExemptionReason(line.taxCategory, line.taxRate) &&
    line.taxCategory !== "reverse_charge"
    ? { ...line, taxCategory: "exempt" }
    : line;
}

const FIELD_REASONS = new Map([
  ["name", "text_invalid"],
  ["reasonNote", "text_invalid"],
  ["description", "text_invalid"],
  ["exemptionReasonText", "text_invalid"],
  ["notes", "text_invalid"],
  ["terms", "text_invalid"],
  ["quantity", "invalid_amount"],
  ["unitPrice", "invalid_amount"],
  ["taxRate", "invalid_amount"],
  ["exchangeRate", "exchange_rate_invalid"],
]);

/** Fields whose "not valid" text names the field to the user. */
const NAMED_FIELDS = new Set([
  "contactId",
  "issueDate",
  "dueDate",
  "validUntil",
  "currencyCode",
  "unit",
]);

/** The text key and line for values the form's own schema refuses. */
export function saleFormRefusal(
  issues: z.core.$ZodIssue[],
): ReturnType<typeof saleErrorKey> & { field?: string } {
  const [first] = issues;
  if (first.code === "unrecognized_keys") return { key: "generic" };
  const [field, index, lineField] = first.path;
  const name = String(lineField ?? field);
  let reason = FIELD_REASONS.get(name) ?? "invalid_value";
  if (field === "lines" && index === undefined) {
    reason = first.code === "too_big" ? "too_many_lines" : "empty_document";
  }
  if (first.message === AMOUNT_TOO_LARGE_MESSAGE) {
    reason = field === "total" ? "total_too_large" : "line_too_large";
  }
  const refusal = saleErrorKey({
    code: "invalid_input",
    issues: [
      { path: "reason", message: reason },
      { path: first.path.join("."), message: first.code },
    ],
  });
  return refusal.key === "invalidValue" && NAMED_FIELDS.has(name)
    ? { ...refusal, field: name }
    : refusal;
}

/** The fields the sale and the quote input share. */
function commonInput(form: SaleFormValues, baseCurrency: string) {
  return {
    contactId: form.contactId,
    issueDate: form.issueDate,
    currencyCode: form.currencyCode,
    pricesIncludeTax: form.pricesIncludeTax,
    attemptId: form.attemptId,
    ...(form.exchangeRate &&
      form.currencyCode !== baseCurrency && {
        exchangeRate: form.exchangeRate,
      }),
    notes: textOrBlank(form.notes),
    terms: textOrBlank(form.terms),
    lines: toDocumentLines(form.lines.map(withExemption)),
  };
}

/** The input of `create_invoice` for the values of the form; `baseCurrency` is the organisation's own currency. */
export function toSaleInput(form: SaleFormValues, baseCurrency: string) {
  return {
    ...commonInput(form, baseCurrency),
    ...(form.dueDate !== undefined && { dueDate: form.dueDate }),
  };
}

/** The input of `create_quote` for the values of the form. */
export function toQuoteInput(form: QuoteFormValues, baseCurrency: string) {
  return {
    ...commonInput(form, baseCurrency),
    validUntil: form.validUntil,
  };
}
