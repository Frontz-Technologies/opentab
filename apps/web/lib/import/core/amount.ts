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

// Digits with at most one decimal part, or groups of exactly three with one
// separator kind, then an optional decimal in the other kind.
const SHAPE = /^(?:\d+(?:[.,]\d+)?|\d{1,3}(?:([.,])\d{3})+(?:(?!\1)[.,]\d+)?)$/;

// Currency signs, "%" and a leading or trailing currency word are noise. Spaces
// and apostrophes mark thousands only before exactly three digits.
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
 * True when a value reads two ways: "1.500" in "eu" is 1.5 or 1500; refused,
 * not guessed. `strict` is on for quantities and capped columns (tax rate);
 * money has its own rule.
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
 * Reads a CSV cell in the user's number format into a "."-decimal string
 * ("1.234,56" in "eu" gives "1234.56"), or null if it is not a number with at
 * most `decimals` places. Never guesses: money "1.234" is 1234 in "eu", refused
 * in "us".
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
  const reading = decimals === 2 ? "amount" : "number";
  const dotDecimal = readMoneyText(cleaned, format, reading).replace(
    decimalSign,
    ".",
  );
  return new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(dotDecimal)
    ? dotDecimal
    : null;
}
