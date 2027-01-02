import type { z } from "zod";
import type { ImporterDescriptor, ImportMessage, RowResult } from "./types";
import { computeIdempotencyKey } from "./idempotency";
import { mappedCells } from "./cell-text";
import {
  centsText,
  DISPLAY_NAME_MAX,
  lineAmounts,
  MOST_AMOUNT_CENTS,
  NAME_TOO_LONG,
  TAX_ID_UNREADABLE,
  TAX_EXCEEDS_TOTAL,
} from "./row-fields";
import { MOST_AMOUNT } from "@/lib/books/client";
import { isAmbiguousQuantity, readImportAmount } from "./amount";
import type { NumberFormat } from "@/lib/validation";

// Reads amount columns in the user's number format as dot-decimal text; one
// error per unreadable or missing amount; never silently 0.
function readAmounts(
  projected: Record<string, string>,
  descriptor: ImporterDescriptor<Record<string, unknown>>,
  format: NumberFormat,
): ImportMessage[] {
  const errors: ImportMessage[] = [];
  for (const [field, decimals] of Object.entries(
    descriptor.amountFields ?? {},
  )) {
    const text = projected[field];
    if (text === undefined) {
      const required = descriptor.fields.find(
        (f) => f.name === field,
      )?.required;
      if (required)
        errors.push({ key: "errorAmountMissing", values: { field } });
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
          ? { key: "errorAmountAmbiguous", values: { field, value: text } }
          : {
              key: "errorAmountUnreadable",
              values: { field, value: text, decimals },
            },
      );
    } else if (
      descriptor.amountMax?.[field] !== undefined &&
      Number(read) > descriptor.amountMax[field]
    ) {
      errors.push({
        key: "errorAmountTooHigh",
        values: { field, value: text, max: descriptor.amountMax[field] },
      });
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
    if (line !== null && line.total > MOST_AMOUNT_CENTS) {
      errors.push({
        key: "errorLineTotalTooHigh",
        values: { value: centsText(line.total), max: MOST_AMOUNT },
      });
    }
  }
  return errors;
}

// Words the issues the user can cause with a file (bad date, text too long);
// the rest keep the schema's message.
function issueMessage(issue: z.core.$ZodIssue): ImportMessage {
  const column = issue.path.join(".");
  if (issue.message === NAME_TOO_LONG) {
    return {
      key: "errorNameTooLong",
      values: { max: DISPLAY_NAME_MAX },
      column,
    };
  }
  if (issue.message === TAX_ID_UNREADABLE) {
    return { key: "errorTaxIdCharacters", column };
  }
  if (issue.message === TAX_EXCEEDS_TOTAL) {
    return { key: "errorTaxExceedsTotal", column };
  }
  if (issue.code === "invalid_format" && issue.format === "date") {
    return { key: "errorInvalidDate", column };
  }
  if (issue.code === "too_big" && issue.origin === "string") {
    return {
      key: "errorTextTooLong",
      values: { max: Number(issue.maximum) },
      column,
    };
  }
  return { key: "errorSchema", values: { message: issue.message }, column };
}

export function validateRows<T extends Record<string, unknown>>(
  rows: Record<string, string>[],
  mapping: Record<string, string | null>,
  descriptor: ImporterDescriptor<T>,
  orgId: string,
  numberFormat: NumberFormat,
): RowResult<T>[] {
  const results: RowResult<T>[] = [];
  let rowNumber = 2; // header is line 1
  // Over the whole file, so a batch or a second pass gives the same keys.
  const repeats = new Map<string, number>();
  for (const raw of rows) {
    const projected = mappedCells(raw, mapping);
    const amountErrors = readAmounts(projected, descriptor, numberFormat);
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
                  !amountErrors.some(
                    (e) => e.values?.field === String(i.path[0]),
                  ),
              )
              .map(issueMessage)),
      ];
      results.push({ kind: "blocked", rowNumber, raw, messages });
    } else {
      const data = parsed.data;
      const parts = descriptor.idempotencyKeyParts(data, orgId);
      let idempotencyKey = computeIdempotencyKey(parts);
      if (descriptor.repeatsAreSeparate?.(data)) {
        const nth = (repeats.get(idempotencyKey) ?? 0) + 1;
        repeats.set(idempotencyKey, nth);
        // Tagged, because the last part of a key may be a tax ID.
        if (nth > 1)
          idempotencyKey = computeIdempotencyKey([...parts, `nth:${nth}`]);
      }
      results.push({ kind: "ok", rowNumber, data, idempotencyKey });
    }
    rowNumber++;
  }
  return results;
}
