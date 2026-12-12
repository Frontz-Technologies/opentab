import { z } from "zod";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import { MONEY_MAX } from "@/lib/validation";

// A calendar date as YYYY-MM-DD. "2026-02-31" is refused.
export const importDate = z.iso.date();

// Optional text. A blank cell counts as missing. Text longer than `max` is
// refused, so the database column never has to.
export function optionalText(max: number) {
  return z
    .string()
    .max(max)
    .optional()
    .transform((v) => v || undefined);
}

// Required text, at least one character and at most `max`.
export function requiredText(max: number) {
  return z.string().min(1).max(max);
}

// True when one line's total, tax included, fits the money columns. The line
// is saved after its invoice, so an overflow there would fail too late.
export function lineTotalFits(line: {
  quantity: string;
  unitPrice: string;
  taxRate: string;
}): boolean {
  const { lineTotal } = calculateLineTotal({
    ...line,
    usesInclusiveTax: false,
  });
  // A value that is not a number is reported by its own field.
  return !(Number(lineTotal) > MONEY_MAX);
}

export const LINE_TOTAL_TOO_HIGH = {
  message: "the line total is more than the amount a column can hold",
  path: ["unitPrice"],
};
