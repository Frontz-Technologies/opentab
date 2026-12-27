import type { z } from "zod";
import type { SaleFormLine, SaleFormValues } from "@/lib/entities";
import { saleErrorKey } from "./sale-error-key";
import { toDocumentLines } from "./sale-lines";

function textOrBlank(text: string | null | undefined): string | null {
  if (text == null || text.trim() === "") return null;
  return text;
}

/** VAT typed as 0 on a normal line is an exemption that needs its reason; only a product marked zero rated goes without. */
function withExemption(line: SaleFormLine): SaleFormLine {
  const normal =
    line.taxCategory === "standard" || line.taxCategory === "reduced";
  return normal && Number(line.taxRate) === 0
    ? { ...line, taxCategory: "exempt" }
    : line;
}

const FIELD_REASONS = new Map([
  ["name", "text_invalid"],
  ["description", "text_invalid"],
  ["exemptionReasonText", "text_invalid"],
  ["notes", "text_invalid"],
  ["terms", "text_invalid"],
  ["quantity", "invalid_amount"],
  ["unitPrice", "invalid_amount"],
  ["taxRate", "invalid_amount"],
  ["exchangeRate", "exchange_rate_invalid"],
]);

/** The text key and line for values the form's own schema refuses. */
export function saleFormRefusal(
  issues: z.core.$ZodIssue[],
): ReturnType<typeof saleErrorKey> {
  const [first] = issues;
  if (first.code === "unrecognized_keys") return { key: "generic" };
  const [field, index, lineField] = first.path;
  let reason = FIELD_REASONS.get(String(lineField ?? field)) ?? "invalid_value";
  if (field === "lines" && index === undefined) {
    reason = first.code === "too_big" ? "too_many_lines" : "empty_document";
  }
  return saleErrorKey({
    code: "invalid_input",
    issues: [
      { path: "reason", message: reason },
      { path: first.path.join("."), message: first.code },
    ],
  });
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
    lines: toDocumentLines(form.lines.map(withExemption)),
  };
}
