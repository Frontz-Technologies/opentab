import type { ExtractedExpenseData } from "@/lib/expenses";
import type { Classification } from "./classify-extraction";
import { quoteShowsPayment } from "./quote-rules";
import { NUMERIC_DATE, TIME } from "./quote-tokens";

/** The proof column holds this much. */
const MOST_CHARS = 200;
const FEWEST_CHARS = 2;
/** A run this long, separators and all, is taken for a card or account number. */
const LONG_DIGITS =
  /\p{Nd}(?:(?:\p{Zs}?[\p{Pd}./]\p{Zs}?|\p{Zs})?\p{Nd}){7,}/gu;
/** Dates, times and amounts with two decimals: set aside, so they are never taken for part of such a number. */
const SET_ASIDE = new RegExp(
  String.raw`((?<![\p{Nd}./-])(?:${NUMERIC_DATE})(?![\p{Nd}./-])|${TIME}|\p{Nd}+(?:[.,]\p{Nd}{3})*[.,]\p{Nd}{2}(?![.,/]?\p{Nd}))`,
  "u",
);

const lastFour = (run: string) => run.replace(/\P{Nd}/gu, "").slice(-4);

/**
 * A quote as it may be stored and shown: one line of printable text, with only
 * the last four of any long run of digits.
 */
function cleanQuote(quote: string): string {
  return (
    quote
      .replace(/\p{Cf}/gu, "")
      .replace(/\s+/g, " ")
      .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
      .split(SET_ASIDE)
      // The split gives text, what was set aside, and the date's own separator.
      .map((part, i) => {
        if (i % 3 === 2) return "";
        return i % 3 ? part : part?.replace(LONG_DIGITS, lastFour);
      })
      .join("")
      .trim()
  );
}

/**
 * The words of a file that show its money was paid, fit to store and show, or
 * null. Two things must agree: the reader answers that the document says paid
 * in full, and its copied words pass the grammar (`quoteShowsPayment`). A
 * demand left out is not one that says there is none. `total` is the file's
 * total when it could be read; `orgCurrency` stands in for one not read.
 * This alone never pays anything: see
 * `paidProofOf`.
 */
/** A balance of nothing: every figure is zero, written as money. */
const isZeroBalance = (words: string): boolean => {
  const figures = words.match(/\d+(?:[.,]\d+)*/g) ?? [];
  return (
    figures.every((f) => /^0+(?:[.,]0+)*$/.test(f)) &&
    figures.some((f) => /^0+[.,]00$/.test(f))
  );
};

/**
 * Whether a file that shows no proof of payment speaks against one: it asks
 * for money, or says the payment failed or came back.
 */
export function saysStillOwed(data: ExtractedExpenseData): boolean {
  if (data.paymentStatus === "failed_or_refunded") return true;
  const demand = data.paymentDemand?.trim();
  return !!demand && !isZeroBalance(demand);
}

export function proofQuoteOf(
  data: ExtractedExpenseData,
  total: string | null,
  now: Date = new Date(),
  orgCurrency: string | null = null,
): string | null {
  if (data.paymentStatus !== "paid_in_full") return null;
  if (data.documentType === "other" || data.documentType === "credit_note") {
    return null;
  }
  if (typeof data.paymentDemand !== "string") return null;
  const quote = cleanQuote(data.paymentProof ?? "");
  const length = [...quote].length;
  if (length < FEWEST_CHARS || length > MOST_CHARS) return null;
  const demand = cleanQuote(data.paymentDemand);
  const currency = data.currency?.trim().toUpperCase();
  const paper = {
    total,
    currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : orgCurrency,
    today: now,
  };
  return quoteShowsPayment(quote, demand, paper) ? quote : null;
}

/** The proof that pays a bill by itself: only a complete reading has one. */
export function paidProofOf(
  data: ExtractedExpenseData,
  reading: Classification,
  now?: Date,
  orgCurrency?: string | null,
): string | null {
  return reading.kind === "complete"
    ? proofQuoteOf(data, reading.record.amount, now, orgCurrency)
    : null;
}
