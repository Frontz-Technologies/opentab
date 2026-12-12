import { z } from "zod";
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

// True when one line's total, tax included, fits the money columns. The line
// is saved after its invoice, so an overflow there would fail too late. Same
// rounding as calculateLineTotal (half up, to the cent). A value that is not
// a number passes here: its own field reports it.
export function lineTotalFits(line: {
  quantity: string;
  unitPrice: string;
  taxRate: string;
}): boolean {
  const qty = scaled(line.quantity, 4);
  const price = scaled(line.unitPrice, 2);
  const rate = scaled(line.taxRate, 2);
  if (qty === null || price === null || rate === null) return true;
  const net = roundedDiv(qty * price, TEN_THOUSAND);
  const total = net + roundedDiv(net * rate, TEN_THOUSAND);
  return total <= BigInt(Math.round(MONEY_MAX * 100));
}

export const LINE_TOTAL_TOO_HIGH = {
  message: "the line total is more than the amount a column can hold",
  path: ["unitPrice"],
};
