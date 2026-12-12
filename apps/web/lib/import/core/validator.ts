import type { z } from "zod";
import type { ImporterDescriptor, RowResult } from "./types";
import { computeIdempotencyKey } from "./idempotency";
import {
  centsText,
  DISPLAY_NAME_MAX,
  lineAmounts,
  MONEY_MAX_CENTS,
  NAME_TOO_LONG,
  TAX_EXCEEDS_TOTAL,
} from "./row-fields";
import { MONEY_MAX } from "@/lib/validation";
import {
  isAmbiguousQuantity,
  readImportAmount,
  type AmountMessages,
} from "./amount";
import type { NumberFormat } from "@/lib/validation";

// Rewrites each amount column in `projected` to dot-decimal text
// ("1.234,56" becomes "1234.56") and returns one error per unreadable or
// missing required amount. An unreadable amount never becomes 0.
function readAmounts(
  projected: Record<string, string>,
  descriptor: ImporterDescriptor<Record<string, unknown>>,
  format: NumberFormat,
  texts: AmountMessages,
): string[] {
  const errors: string[] = [];
  for (const [field, decimals] of Object.entries(
    descriptor.amountFields ?? {},
  )) {
    const text = projected[field];
    if (text === undefined) {
      const required = descriptor.fields.find(
        (f) => f.name === field,
      )?.required;
      if (required) errors.push(texts.missing(field));
      continue;
    }
    // A quantity or a rate with one separator and three digits after it is
    // asked about, not guessed.
    const strict =
      decimals === 4 || (descriptor.strictAmounts?.includes(field) ?? false);
    const read = readImportAmount(text, decimals, format, strict);
    if (read === null) {
      errors.push(
        isAmbiguousQuantity(text, format, strict)
          ? texts.ambiguous(field, text)
          : texts.unreadable(field, text, decimals),
      );
    } else if (
      descriptor.amountMax?.[field] !== undefined &&
      Number(read) > descriptor.amountMax[field]
    ) {
      errors.push(texts.tooHigh(field, text, descriptor.amountMax[field]));
    } else {
      projected[field] = read;
    }
  }
  if (errors.length === 0 && descriptor.checksLineTotal) {
    const line = lineAmounts({
      quantity: projected.quantity,
      unitPrice: projected.unitPrice,
      taxRate: projected.taxRate,
    });
    if (line !== null && line.total > MONEY_MAX_CENTS) {
      errors.push(texts.lineTotalTooHigh(centsText(line.total), MONEY_MAX));
    }
  }
  return errors;
}

// The text of one row-schema issue. The few the user can cause with a file
// (a date that does not exist, text longer than its column, a name too long
// for the display name) are translated; the rest keep the schema's message.
function issueText(issue: z.core.$ZodIssue, texts: AmountMessages): string {
  if (issue.message === NAME_TOO_LONG) {
    return texts.nameTooLong(DISPLAY_NAME_MAX);
  }
  if (issue.message === TAX_EXCEEDS_TOTAL) return texts.taxExceedsTotal();
  if (issue.code === "invalid_format" && issue.format === "date") {
    return texts.invalidDate();
  }
  if (issue.code === "too_big" && issue.origin === "string") {
    return texts.textTooLong(Number(issue.maximum));
  }
  return issue.message;
}

// For each parsed row:
//   1. Project the raw row through the user's mapping (header →
//      canonical field). Skipped columns drop out.
//   2. Read the amount columns in the user's number format; a bad one
//      blocks the row. Then Zod-parse against the descriptor's rowSchema.
//   3. On success, compute the idempotency key; emit "ok".
//   4. On failure, emit "blocked" with the field-level messages.
export function validateRows<T extends Record<string, unknown>>(
  rows: Record<string, string>[],
  mapping: Record<string, string | null>,
  descriptor: ImporterDescriptor<T>,
  orgId: string,
  numberFormat: NumberFormat,
  texts: AmountMessages,
): RowResult<T>[] {
  const results: RowResult<T>[] = [];
  let rowNumber = 2; // header is line 1
  for (const raw of rows) {
    const projected: Record<string, string> = {};
    for (const [header, canonical] of Object.entries(mapping)) {
      if (canonical && raw[header] !== undefined && raw[header] !== "") {
        projected[canonical] = raw[header];
      }
    }
    const amountErrors = readAmounts(
      projected,
      descriptor,
      numberFormat,
      texts,
    );
    const parsed = descriptor.rowSchema.safeParse(projected);
    if (amountErrors.length > 0 || !parsed.success) {
      const messages = [
        ...amountErrors,
        ...(parsed.success
          ? []
          : // The schema also rejects an amount readAmounts refused; keep
            // the clearer amount message only.
            parsed.error.issues
              .filter(
                (i) =>
                  !amountErrors.some((e) =>
                    e.startsWith(`${String(i.path[0])}:`),
                  ),
              )
              .map((i) => `${i.path.join(".")}: ${issueText(i, texts)}`)),
      ];
      results.push({ kind: "blocked", rowNumber, raw, messages });
    } else {
      const data = parsed.data;
      const idempotencyKey = computeIdempotencyKey(
        descriptor.idempotencyKeyParts(data, orgId),
      );
      results.push({ kind: "ok", rowNumber, data, idempotencyKey });
    }
    rowNumber++;
  }
  return results;
}
