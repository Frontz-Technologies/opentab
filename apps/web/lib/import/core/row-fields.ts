import { z } from "zod";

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

// One line's total, tax included, as "1234.56" (same rounding as
// calculateLineTotal: half up, to the cent), or null when a value is not a
// number: its own field reports that. The line is saved after its invoice, so
// a total the money column cannot hold has to be caught in the preview.
export function lineTotalOf(line: {
  quantity: string;
  unitPrice: string;
  taxRate: string;
}): string | null {
  const qty = scaled(line.quantity, 4);
  const price = scaled(line.unitPrice, 2);
  const rate = scaled(line.taxRate, 2);
  if (qty === null || price === null || rate === null) return null;
  const net = roundedDiv(qty * price, TEN_THOUSAND);
  const cents = (net + roundedDiv(net * rate, TEN_THOUSAND))
    .toString()
    .padStart(3, "0");
  return `${cents.slice(0, -2)}.${cents.slice(-2)}`;
}
