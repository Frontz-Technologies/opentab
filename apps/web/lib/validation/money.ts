import { z } from "zod";

// Reads "1.234,56", "1,234.56", "1 234,56", "1234.56" and "3,99" as plain
// dot-decimal text. With both separators the last one is the decimal point.
// A separator that repeats is a thousands mark ("1.234.567" is 1234567).
// A lone separator is the decimal point, so "1,234" reads as 1.234: the
// text alone cannot tell it from one thousand two hundred thirty-four.
function toDotDecimal(s: string): string {
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? "." : ",";
    const thousands = decimal === "." ? "," : ".";
    return s.split(thousands).join("").replace(decimal, ".");
  }
  const sep = lastDot >= 0 ? "." : ",";
  const parts = s.split(sep);
  if (parts.length > 2) {
    // Thousands marks sit between groups of three digits: "1.234.567".
    return /^\d{1,3}(\D\d{3})+$/.test(s) ? parts.join("") : "";
  }
  return s.replace(",", ".");
}

// Normalize a money-shaped value (number or string from any source — AI
// extraction, CSV import, manual paste, legacy data) to a plain decimal
// string the server schema's strict regex accepts.
//
// Rules:
//   - null/undefined/non-string-or-number → fallback
//   - strip currency symbols €$£¥ and spaces (see toDotDecimal for the
//     separators; European and US styles both work, whatever the input UI)
//   - parse as Number; reject negatives / NaN / Infinity → fallback
//   - round via .toFixed(maxDecimals) so trailing zeros are dropped
//
// Used both as the safety net for AI extraction (lib/expenses/ai-extraction)
// and as the preprocess step inside the moneyString / taxRateString /
// quantityString Zod helpers below.
export function normalizeMoneyString(
  v: unknown,
  fallback: string,
  maxDecimals: number,
): string {
  let raw: string;
  if (v == null) return fallback;
  if (typeof v === "number") raw = String(v);
  else if (typeof v === "string") raw = v;
  else return fallback;

  const cleaned = toDotDecimal(
    raw.replace(/[€$£¥]/g, "").replace(/[\s\u00a0\u202f'’]/g, ""),
  );
  if (cleaned === "") return fallback;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Number(n.toFixed(maxDecimals)).toString();
}

// Largest values the numeric(12,2) and numeric(12,4) columns hold. The CSV
// importers refuse anything above them, so a row never reaches the database
// only to be refused there. Not derived from MONEY_REGEX: the regex checks the
// format, these check the value.
export const MONEY_MAX = 9_999_999_999.99;
export const QUANTITY_MAX = 99_999_999.9999;

const MONEY_REGEX = /^\d+(\.\d{1,2})?$/;
const QUANTITY_REGEX = /^\d+(\.\d{1,4})?$/;

export const moneyString = z.preprocess(
  (v) => normalizeMoneyString(v, "0", 2),
  z.string().regex(MONEY_REGEX),
);

export const taxRateString = z.preprocess(
  (v) => normalizeMoneyString(v, "0", 2),
  z.string().regex(MONEY_REGEX),
);

export const quantityString = z.preprocess(
  (v) => normalizeMoneyString(v, "1", 4),
  z.string().regex(QUANTITY_REGEX),
);

export type NumberFormat = "us" | "eu" | "fr";

export const SEPARATORS: Record<
  NumberFormat,
  { decimal: string; thousand: string }
> = {
  us: { decimal: ".", thousand: "," },
  eu: { decimal: ",", thousand: "." },
  fr: { decimal: ",", thousand: " " },
};

// Unicode private-use codepoint used as a sentinel during the swap. Safe
// because Intl.NumberFormat("en", ...) only ever emits ASCII digits, "," ".",
// currency symbols, whitespace, "K"/"M" suffixes and "-" — never U+E000.
const SENTINEL = "";

export function localizeSeparators(
  formatted: string,
  format: NumberFormat,
): string {
  // The us format IS the canonical en output — skip the rewrite entirely.
  // MoneyDisplay renders dozens of values per line-items grid, so cutting
  // three regex passes for the most common branch is worthwhile.
  if (format === "us") return formatted;
  const sep = SEPARATORS[format];
  return formatted
    .replace(/,/g, SENTINEL)
    .replace(/\./g, sep.decimal)
    .replace(new RegExp(SENTINEL, "g"), sep.thousand);
}

export const NUMBER_FORMATS: readonly NumberFormat[] = ["us", "eu", "fr"];

// Reads text typed or pasted into a money field and returns it with the
// format's own decimal sign and nothing but digits and a leading "-", so the
// number input can parse it. Digit grouping is dropped.
//
// The last "." or "," is the decimal sign, unless that sign appears more than
// once (then every one is a thousands separator). One exception: in a money
// field (2 decimals) a lone sign that is not the format's own one is a
// thousands separator when exactly three digits follow it and one to three
// precede it ("1.000" in "eu" is one thousand). Quantity fields (4 decimals)
// have no exception: "1.500" is 1.5.
export function readMoneyText(
  text: string,
  format: NumberFormat,
  decimalScale: 2 | 4,
): string {
  // A currency word and its dot ("kr. 500", "Fr. 500") is not a decimal sign.
  const kept = text.replace(/\p{L}{2,}\.?/gu, "").replace(/[^0-9.,-]/g, "");
  const negative = kept.startsWith("-");
  // A sign with no digit after it ("42,50 kr.", "42.") is not a decimal sign.
  const s = kept.replace(/-/g, "").replace(/[.,]+$/, "");
  const sign = negative ? "-" : "";

  const last = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  if (last < 0) return sign + s;

  const own = SEPARATORS[format].decimal;
  const lastChar = s[last];
  const other = lastChar === "." ? "," : ".";
  let isDecimal = s.split(lastChar).length === 2;
  if (
    isDecimal &&
    decimalScale === 2 &&
    lastChar !== own &&
    !s.includes(other)
  ) {
    const after = s.length - last - 1;
    // A group of thousands never starts with a zero: "0.500" is a half.
    if (after === 3 && last >= 1 && last <= 3 && s[0] !== "0")
      isDecimal = false;
  }

  if (!isDecimal) return sign + s.replace(/[.,]/g, "");
  const whole = s.slice(0, last).replace(/[.,]/g, "");
  return `${sign}${whole}${own}${s.slice(last + 1)}`;
}
