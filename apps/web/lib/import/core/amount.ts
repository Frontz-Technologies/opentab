import { readMoneyText, SEPARATORS } from "@/lib/validation";
import type { NumberFormat } from "@/lib/validation";

// Currency signs, currency words ("EUR", "kr.") and every kind of space are
// not part of the number.
const NOISE = /[\p{Sc}\s  '’]|\p{L}{2,}\.?/gu;

// What is left must be plain digits with at most one decimal part, or digits
// in groups of exactly three with one separator kind, then an optional decimal
// part that uses the other kind. Anything else ("1.2.3", "12a", "1e5",
// "(12.50)", "-5") is not an amount.
const SHAPE = /^(?:\d+(?:[.,]\d+)?|\d{1,3}(?:([.,])\d{3})+(?:(?!\1)[.,]\d+)?)$/;

/**
 * Reads an amount from a CSV cell in the user's own number format and returns
 * it with "." as the decimal sign ("1.234,56" in "eu" gives "1234.56"), or
 * `null` when it is not a number that fits `decimals` places. Never guesses:
 * "1.234" is 1234 in "eu" and not an amount in "us" (three decimals).
 */
export function readImportAmount(
  text: string,
  decimals: 2 | 4,
  format: NumberFormat,
): string | null {
  const cleaned = text.replace(NOISE, "");
  if (!SHAPE.test(cleaned)) return null;
  const own = SEPARATORS[format].decimal;
  const read = readMoneyText(cleaned, format, decimals).replace(own, ".");
  const allowed = new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`);
  return allowed.test(read) ? read : null;
}
