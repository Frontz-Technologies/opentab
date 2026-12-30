import { z } from "zod";
import { MONEY_MAX } from "@/lib/validation";
import { cellText } from "./cell-text";

// A calendar date as YYYY-MM-DD. "2026-02-31" is refused.
export const importDate = z.iso.date();

// A document number of a file, read the one way: "INV-1 " and "INV-1" are one
// number and a cell of only blanks is no number. The row schema and the
// grouping (documentNumbers) must read a number the same way, or a half
// refused document is saved.
export function documentNumber(max: number) {
  return z.preprocess((value) => {
    const text = cellText(value);
    return text === "" ? undefined : text;
  }, optionalText(max));
}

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

// "12.5" with `scale` decimals as a whole number (12.5 at scale 4 is 125000),
// or null when it is not plain digits.
function scaled(text: string, scale: number): bigint | null {
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  return BigInt(whole + frac.padEnd(scale, "0").slice(0, scale));
}

const TEN_THOUSAND = BigInt(10000);
const roundedDiv = (num: bigint, den: bigint) =>
  (BigInt(2) * num + den) / (BigInt(2) * den);

// Marks a contact whose first and last name together are too long for the
// display name column. The validator swaps it for the translated text.
export const NAME_TOO_LONG = "name-too-long";
export const DISPLAY_NAME_MAX = 255;

// Line tax and total in cents, rounded half up like calculateLineTotal. Null if
// a value is not a number; its own field reports that. Lines save after the
// invoice, so overflow must surface in the preview.
export function lineAmounts(line: {
  quantity: string;
  unitPrice: string;
  taxRate: string;
}): { tax: bigint; total: bigint } | null {
  const qty = scaled(line.quantity, 4);
  const price = scaled(line.unitPrice, 2);
  const rate = scaled(line.taxRate, 2);
  if (qty === null || price === null || rate === null) return null;
  const net = roundedDiv(qty * price, TEN_THOUSAND);
  const tax = roundedDiv(net * rate, TEN_THOUSAND);
  return { tax, total: net + tax };
}

// Marks an expense whose tax is more than its total. The validator swaps it
// for the translated text.
export const TAX_EXCEEDS_TOTAL = "tax-exceeds-total";

// Net of a gross total, in whole cents; null if tax exceeds total or a value is
// not an amount. Never above the total, so it fits wherever the total does.
export function netFromTotal(total: string, tax: string): string | null {
  const t = scaled(total, 2);
  const x = scaled(tax, 2);
  if (t === null || x === null || x > t) return null;
  return centsText(t - x);
}

export const MONEY_MAX_CENTS = BigInt(Math.round(MONEY_MAX * 100));

// Cents as "1234.56".
export function centsText(cents: bigint): string {
  const digits = cents.toString().padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
