import { z } from "zod";

// Last separator is the decimal point; a repeated one is a thousands mark. A
// lone separator is decimal, so "1,234" reads as 1.234.
export function toDotDecimal(s: string): string {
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

// Normalizes money-shaped input to a decimal string the server accepts. Rejects
// negatives, NaN and Infinity; rounds via toFixed(maxDecimals).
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

/**
 * "1 234,5 €" style text to a plain decimal with at most 2 places, or "". More
 * than 2 decimals ("1,234") may be a thousands separator, not guessed.
 */
export function toAmount(v: string | null): string {
  const plain = (v ?? "").replace(/[€$£¥\s]/g, "").replace(",", ".");
  // Digits only: Number() would also take "0x10" or "1e3".
  if (!/^\d+(\.\d{1,2})?$/.test(plain)) return "";
  return Number(Number(plain).toFixed(2)).toString();
}

// Max values numeric(12,2) and numeric(12,4) hold; CSV importers refuse more.
// Not from MONEY_REGEX: the regex checks format, these check value.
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

// Private-use sentinel; Intl.NumberFormat("en") never emits U+E000.
const SENTINEL = "";

export function localizeSeparators(
  formatted: string,
  format: NumberFormat,
): string {
  // The us format is already canonical en output, so skip the rewrite.
  // MoneyDisplay renders dozens of values per grid, so the fast path pays.
  if (format === "us") return formatted;
  const sep = SEPARATORS[format];
  return formatted
    .replace(/,/g, SENTINEL)
    .replace(/\./g, sep.decimal)
    .replace(new RegExp(SENTINEL, "g"), sep.thousand);
}

export const NUMBER_FORMATS: readonly NumberFormat[] = ["us", "eu", "fr"];

// Reads typed money text to digits, the format's decimal sign, and "-". The
// last "." or "," is the decimal sign unless it repeats. In 2-decimal fields a
// lone foreign sign is thousands if 3 digits follow and 1-3 precede ("1.000"
// in eu). 4-decimal fields have no exception: "1.500" is 1.5.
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
