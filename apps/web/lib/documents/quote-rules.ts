import { DE } from "./proof-words/de";
import { EL } from "./proof-words/el";
import { EN } from "./proof-words/en";
import { ES } from "./proof-words/es";

/**
 * What the words and amounts of a quote may prove. The safe side is always
 * "not paid": a missed proof costs one click, a wrong one hides a debt.
 */

const LANGUAGES = [EN, EL, ES, DE];

/** Lower case, without accents. */
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const MONTHS = LANGUAGES.flatMap((l) => l.months).join("|");
const NUMERIC_DATE = String.raw`\d{1,2}([./-])\d{1,2}\1\d{2,4}|\d{4}-\d{2}-\d{2}`;
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2})?`;
/** A date or a time, never a part of a longer number. */
const DATE_OR_TIME = new RegExp(
  String.raw`(?<![\d./-])(?:${NUMERIC_DATE}|${TIME})(?![\d./:-])`,
  "g",
);
const NAMED_DATE = new RegExp(
  String.raw`(?<!\d)\d{1,2}\.?\s+(?:de\s+)?(?:${MONTHS})(?:\s+(?:de\s+)?\d{4})?`,
  "g",
);

const wordList = (pick: "paid" | "open") =>
  LANGUAGES.flatMap((l) => l[pick]).map((entry) => entry.split(" "));
const PAID_WORDS = wordList("paid");
const OPEN_WORDS = wordList("open");

const matches = (pattern: string, word: string) =>
  pattern.endsWith("*")
    ? word.startsWith(pattern.slice(0, -1))
    : word === pattern;

const says = (words: string[], list: string[][]) =>
  list.some((phrase) =>
    words.some((_, at) =>
      phrase.every((part, i) => matches(part, words[at + i] ?? "")),
    ),
  );

/** True when the quote says money was handed over and nothing leaves it open. */
export function saysPaid(quote: string): boolean {
  const words = plain(quote).match(/\p{L}+/gu) ?? [];
  return says(words, PAID_WORDS) && !says(words, OPEN_WORDS);
}

/** Digits with whatever separators hold them together. */
const NUMBER =
  /(?<![\d.,])\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,']\d+)*/g;
const CURRENCY = /€|\$|£|(?<!\p{L})(?:ευρω|euros?|eur|usd|gbp|chf)(?!\p{L})/gu;
/** The ways a number is written that have one reading. */
const READABLE = [
  /^\d+([.,]\d{1,2})?$/,
  /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/,
  /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/,
  /^\d{1,3}([ ']\d{3})+([.,]\d{1,2})?$/,
];
/** A card number cut to its last four stands after one of these. */
const CARD_WORDS =
  /(?:visa|mastercard|amex|maestro|card|καρτα|tarjeta|karte|ending)\W*$/u;
/** Any reference number stands after one of these, or after a mask. */
const REFERENCE =
  /(?:[*•#]|x{2,}|(?<!\p{L})(?:code|auth|ref|tid|mid|rrn|aid|nr|κωδ\p{L}*)\W*)\s*$/u;

type Found = { written: string; start: number; end: number; currency: boolean };

/** A currency word or sign belongs to one number: the decimal amounts claim theirs first. */
function numbersIn(text: string): Found[] {
  const found = [...text.matchAll(NUMBER)].map((m) => ({
    written: m[0],
    start: m.index,
    end: m.index + m[0].length,
    currency: false,
  }));
  const signs = [...text.matchAll(CURRENCY)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    taken: false,
  }));
  const beside = (from: number, to: number) => !text.slice(from, to).trim();
  const claim = (n: Found) => {
    const sign =
      signs.find(
        (s) => !s.taken && s.end <= n.start && beside(s.end, n.start),
      ) ??
      signs.find((s) => !s.taken && s.start >= n.end && beside(n.end, s.start));
    if (sign) sign.taken = n.currency = true;
  };
  found.filter((n) => isDecimal(n.written)).forEach(claim);
  found.filter((n) => !isDecimal(n.written)).forEach(claim);
  return found;
}

const isDecimal = (written: string) => /[.,]\d{2}$/.test(written);

function isReference(text: string, { written, start }: Found): boolean {
  if (!/^\d+$/.test(written)) return false;
  const before = text.slice(0, start);
  return (
    written.startsWith("0") ||
    REFERENCE.test(before) ||
    (written.length === 4 && CARD_WORDS.test(before))
  );
}

function centsOf(written: string): number | null {
  if (!READABLE.some((form) => form.test(written))) return null;
  const decimals = /[.,](\d{1,2})$/.exec(written)?.[1] ?? "";
  const whole = written
    .slice(0, written.length - (decimals ? decimals.length + 1 : 0))
    .replace(/\D/g, "");
  return Number(whole) * 100 + Number(decimals.padEnd(2, "0"));
}

/** The amounts of the quote in cents, or null when a number is neither an amount nor a reference. */
function amountsIn(quote: string): number[] | null {
  const text = plain(quote)
    .replace(DATE_OR_TIME, " ; ")
    .replace(NAMED_DATE, " ; ")
    .replace(/\d+(?:[.,]\d+)?\s*%/g, " ; ");
  const amounts: number[] = [];
  for (const n of numbersIn(text)) {
    if (!isDecimal(n.written) && !n.currency) {
      if (isReference(text, n)) continue;
      return null;
    }
    const cents = centsOf(n.written);
    // A minus sign is money going back.
    if (cents === null || /-\s?$/.test(text.slice(0, n.start))) return null;
    amounts.push(cents);
  }
  return amounts;
}

/**
 * True when every amount of the quote is explained: the largest is at least
 * the total, and each other one is the total or the change, or the unexplained
 * ones add up to the total. A quote without amounts says nothing about the sum.
 */
export function coversTotal(quote: string, total: string): boolean {
  const amounts = amountsIn(quote);
  if (amounts === null) return false;
  if (amounts.length === 0) return true;
  const due = Math.round(Number(total) * 100);
  const [largest, ...rest] = [...amounts].sort((a, b) => b - a);
  if (largest < due) return false;
  const odd = rest.filter((a) => a !== due && a !== largest - due);
  return odd.length === 0 || odd.reduce((sum, a) => sum + a, 0) === due;
}
