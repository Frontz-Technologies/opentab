import type { z } from "zod";
import { lineSchema, lineErrorsOf, type LineField } from "./document-line";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";

/** The reason code of a document or line whose stored amount does not fit. */
export const AMOUNT_TOO_LARGE_MESSAGE = "amount_too_large";

/** The most a money column (12,2) holds. */
const MOST_STORED = 9999999999.99;

const tooLarge = (...amounts: string[]) =>
  amounts.some((a) => Math.abs(Number(a)) > MOST_STORED);

export interface AmountOverflow {
  /** Rows whose own tax or total does not fit. */
  lines: number[];
  /** True when every row fits and the sum of them does not. */
  total: boolean;
}

/**
 * Which stored amounts would not fit, worked out with the calculation the save
 * uses. Lines `lineSchema` refuses are skipped: they are named by their own
 * check. Null when everything fits.
 */
export function amountOverflowOf(
  items: unknown[],
  usesInclusiveTax: boolean,
): AmountOverflow | null {
  const lines: number[] = [];
  const valid: Array<z.output<typeof lineSchema>> = [];
  items.forEach((item, i) => {
    const read = lineSchema.safeParse(item);
    if (!read.success) return;
    valid.push(read.data);
    const out = calculateLineTotal({ ...read.data, usesInclusiveTax });
    if (tooLarge(out.taxAmount, out.lineTotal)) lines.push(i);
  });
  if (lines.length) return { lines, total: false };
  const sum = calculateInvoiceTotals(valid, usesInclusiveTax);
  return tooLarge(sum.subtotal, sum.taxAmount, sum.total)
    ? { lines, total: true }
    : null;
}

/** `schema.superRefine(checkAmounts)`: any document with `items` and a tax mode. */
export function checkAmounts(
  data: { items?: unknown[]; usesInclusiveTax?: boolean },
  ctx: z.RefinementCtx,
) {
  const over = amountOverflowOf(data.items ?? [], !!data.usesInclusiveTax);
  for (const row of over?.lines ?? [])
    ctx.addIssue({
      code: "custom",
      message: AMOUNT_TOO_LARGE_MESSAGE,
      path: ["items", row, "lineTotal"],
    });
  if (over?.total)
    ctx.addIssue({
      code: "custom",
      message: AMOUNT_TOO_LARGE_MESSAGE,
      path: ["total"],
    });
}

export interface LineFormErrors {
  rows: Array<LineField[] | undefined>;
  total: boolean;
}

/**
 * What a form shows before it saves: the refused fields of each line, a line
 * whose amount does not fit as `amount`, and the total when only the sum does
 * not fit. Null when the save would take every line.
 */
export function lineFormErrors(
  items: unknown[],
  usesInclusiveTax: boolean,
  schema?: z.ZodType,
): LineFormErrors | null {
  const fields = lineErrorsOf(items, schema) ?? items.map(() => []);
  const over = amountOverflowOf(items, usesInclusiveTax);
  for (const row of over?.lines ?? []) fields[row].push("amount");
  const total = over?.total ?? false;
  if (!total && fields.every((r) => r.length === 0)) return null;
  return { rows: fields.map((r) => (r.length ? r : undefined)), total };
}
