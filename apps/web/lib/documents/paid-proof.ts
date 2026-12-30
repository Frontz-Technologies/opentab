import type { ExtractedExpenseData } from "@/lib/expenses";
import type { Classification } from "./classify-extraction";

/** The proof column holds this much. */
const MOST_CHARS = 200;
const FEWEST_CHARS = 2;
/** A run this long is taken for a card or account number. */
const LONG_DIGITS = /\p{Nd}(?:[\p{Zs}\p{Pd}]?\p{Nd}){7,}/gu;
/** An amount with two decimals: kept apart, so it is never taken for part of a card number. */
const DECIMAL_AMOUNT =
  /(\p{Nd}+(?:[.,]\p{Nd}{3})*[.,]\p{Nd}{2}(?![.,]?\p{Nd}))/u;

const lastFour = (run: string) => run.replace(/\P{Nd}/gu, "").slice(-4);

/**
 * A quote as it may be stored and shown: one line of printable text, with only
 * the last four of any long run of digits.
 */
function cleanQuote(quote: string): string {
  return quote
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
    .split(DECIMAL_AMOUNT)
    .map((part, i) => (i % 2 ? part : part.replace(LONG_DIGITS, lastFour)))
    .join("")
    .trim();
}

const CURRENCY = String.raw`(?:€|\$|£|ευρώ|euro?s?\b|EUR|USD|GBP|CHF)`;
const BEFORE = new RegExp(`${CURRENCY}\\s*$`, "iu");
const AFTER = new RegExp(`^\\s*${CURRENCY}`, "iu");
/** Digits with whatever separators hold them together. */
const NUMBER = /\d+(?:[.,']\d+| (?=\d{3}(?!\d)))*/g;
/** The ways a number is written that have one reading. */
const READABLE = [
  /^\d+([.,]\d{1,2})?$/,
  /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/,
  /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/,
  /^\d{1,3}([ ']\d{3})+([.,]\d{1,2})?$/,
];

function centsOf(written: string): number | null {
  if (!READABLE.some((form) => form.test(written))) return null;
  const decimals = /[.,](\d{1,2})$/.exec(written)?.[1] ?? "";
  const whole = written
    .slice(0, written.length - (decimals ? decimals.length + 1 : 0))
    .replace(/\D/g, "");
  return Number(whole) * 100 + Number(decimals.padEnd(2, "0"));
}

/**
 * False when the quote names amounts and the largest is below the total, or
 * one of them cannot be read. An amount has two decimals or a currency beside
 * it; a quote without one says nothing about the sum.
 */
function coversTotal(quote: string, total: string): boolean {
  const amounts: (number | null)[] = [];
  for (const found of quote.matchAll(NUMBER)) {
    const written = found[0];
    const end = found.index + written.length;
    const isAmount =
      /[.,]\d{2}$/.test(written) ||
      BEFORE.test(quote.slice(0, found.index)) ||
      AFTER.test(quote.slice(end));
    if (isAmount) amounts.push(centsOf(written));
  }
  if (amounts.length === 0) return true;
  if (amounts.includes(null)) return false;
  return Math.max(...(amounts as number[])) >= Math.round(Number(total) * 100);
}

/**
 * The words of a file that show its money was paid, fit to store and show, or
 * null. There must be no demand for payment: an answer that leaves the demand
 * out is not one that says there is none. `total` is the file's total when it
 * could be read. This alone never pays anything: see `paidProofOf`.
 */
export function proofQuoteOf(
  data: ExtractedExpenseData,
  total: string | null,
): string | null {
  if (data.paymentDemand !== "" || data.documentType === "other") return null;
  if (data.documentType === "credit_note") return null;
  const quote = cleanQuote(data.paymentProof ?? "");
  const length = [...quote].length;
  if (length < FEWEST_CHARS || length > MOST_CHARS) return null;
  if (total !== null && !coversTotal(quote, total)) return null;
  return quote;
}

/** The proof that pays a bill by itself: only a complete reading has one. */
export function paidProofOf(
  data: ExtractedExpenseData,
  reading: Classification,
): string | null {
  return reading.kind === "complete"
    ? proofQuoteOf(data, reading.record.amount)
    : null;
}
