import { readMoneyText, SEPARATORS } from "@/lib/validation";
import type { NumberFormat } from "@/lib/validation";

// Texts for the ways an amount can fail, so the caller can translate them.
export interface AmountMessages {
  missing(field: string): string;
  unreadable(field: string, value: string, decimals: number): string;
  ambiguous(field: string, value: string): string;
  tooHigh(field: string, value: string, max: number): string;
  lineTotalTooHigh(value: string, max: number): string;
  nameTooLong(max: number): string;
  invalidDate(): string;
  textTooLong(max: number): string;
  taxExceedsTotal(): string;
}

// What is left must be plain digits with at most one decimal part, or digits
// in groups of exactly three with one separator kind, then an optional decimal
// part that uses the other kind. Anything else ("1.2.3", "12a", "1e5",
// "(12.50)", "-5", "12 34") is not an amount.
const SHAPE = /^(?:\d+(?:[.,]\d+)?|\d{1,3}(?:([.,])\d{3})+(?:(?!\1)[.,]\d+)?)$/;

// Currency signs, a "%" and a currency word at either end ("EUR 12", "12 EUR",
// "kr. 500") are not part of the number. Spaces and apostrophes count only as
// thousands marks, between a digit and exactly three digits ("1 234", "1'234").
function stripNoise(text: string): string {
  return text
    .replace(/[\p{Sc}%]/gu, "")
    .trim()
    .replace(/^\p{L}{2,3}\.?\s*/u, "")
    .replace(/\s+\p{L}{2,3}\.?$/u, "")
    .replace(/(?<=\d)[\s'\u2019](?=\d{3}(?!\d))/gu, "");
}

// One separator with exactly three digits after it, where the digits before it
// could be a group of thousands ("1.500", never "0.500" or "1234.567").
const THOUSANDS_OR_DECIMAL = /^[1-9]\d{0,2}([.,])\d{3}$/;

/**
 * True when a quantity or a tax rate could be read two ways: "1.500" in "eu"
 * or "1,500" in "us" is either 1.5 or 1500. Such a value is refused, not
 * guessed. `strict` is on for quantities (4 decimals) and for columns with a
 * ceiling (tax rate); money is read by its own rule.
 */
export function isAmbiguousQuantity(
  text: string,
  format: NumberFormat,
  strict: boolean,
): boolean {
  if (!strict) return false;
  const match = THOUSANDS_OR_DECIMAL.exec(stripNoise(text));
  return match !== null && match[1] !== SEPARATORS[format].decimal;
}

/**
 * Reads an amount from a CSV cell in the user's number format and returns it
 * with "." as the decimal sign ("1.234,56" in "eu" gives "1234.56"), or `null`
 * when it is not a number with at most `decimals` places. It never guesses:
 * - money (2 decimals): "1.234" is 1234 in "eu" and refused in "us";
 * - quantity (4 decimals): "1.500" in "eu" or "1,500" in "us" could be 1.5 or
 *   1500, so it is refused; "0.500" and "1,5" are read as decimals.
 */
export function readImportAmount(
  text: string,
  decimals: 2 | 4,
  format: NumberFormat,
  strict: boolean = decimals === 4,
): string | null {
  const cleaned = stripNoise(text);
  if (!SHAPE.test(cleaned)) return null;
  if (isAmbiguousQuantity(text, format, strict)) return null;
  const decimalSign = SEPARATORS[format].decimal;
  const dotDecimal = readMoneyText(cleaned, format, decimals).replace(
    decimalSign,
    ".",
  );
  return new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(dotDecimal)
    ? dotDecimal
    : null;
}
