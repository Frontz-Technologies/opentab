import { DE } from "./proof-words/de";
import { EL } from "./proof-words/el";
import { EN } from "./proof-words/en";
import { ES } from "./proof-words/es";
import type { ProofWords } from "./proof-words/types";

/**
 * How a proof quote is cut into tokens: its words, numbers, dates and marks.
 * What the tokens may say is the grammar's, in `quote-rules.ts`.
 */

const LANGUAGES = [EN, EL, ES, DE];

const KINDS = [
  "paid",
  "datePaid",
  "paidAlone",
  "cardPayment",
  "wallet",
  "method",
  "given",
  "brand",
  "card",
  "change",
  "total",
  "due",
  "open",
  "ignored",
  "slip",
  "approved",
  "authCode",
  "reference",
  "response",
  "terminal",
  "invoice",
  "heading",
  "ending",
  "neutral",
  "onDate",
  "withMethod",
] as const satisfies readonly Exclude<keyof ProofWords, "months">[];
export type WordKind = (typeof KINDS)[number];

/** Longest first, so "balance due" is read before "balance". */
const PHRASES = LANGUAGES.flatMap((language) =>
  KINDS.flatMap((kind) =>
    language[kind].map((phrase) => ({ kind, words: phrase.split(" ") })),
  ),
).sort((a, b) => b.words.length - a.words.length);

const MONTH_NAMES = LANGUAGES.flatMap((language) => language.months);
const MONTH = `(?:${MONTH_NAMES.join("|")})(?!\\p{L})`;

/**
 * A date written in figures, the same for reading a quote and for cleaning it.
 * The named group is the separator, which both halves must share.
 */
export const NUMERIC_DATE = String.raw`\p{Nd}{1,2}(?<sep>[./-])\p{Nd}{1,2}\k<sep>\p{Nd}{2,4}|\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2}`;
export const TIME = String.raw`\p{Nd}{1,2}:\p{Nd}{2}(?::\p{Nd}{2})?`;
const NAMED_DATE = [
  String.raw`\d{1,2}\.?\s+(?:de\s+)?${MONTH}(?:\.?\s+(?:de\s+)?\d{4})?`,
  String.raw`${MONTH}\.?\s+\d{1,2}(?!\d),?(?:\s+\d{4})?`,
].join("|");

/** What a quote is made of. Whatever matches none of these is unknown. */
const LEXEME = new RegExp(
  [
    String.raw`(?<date>(?<![\d./-])(?:${NUMERIC_DATE}|${TIME}|${NAMED_DATE})(?![\d/-]))`,
    String.raw`(?<percent>\d+(?:[.,]\d+)?\s?%)`,
    String.raw`(?<number>\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,']\d+)*)`,
    String.raw`(?<sign>[€$£])`,
    String.raw`(?<mask>[*•#]+)`,
    String.raw`(?<word>\p{L}+)`,
    String.raw`(?<colon>:)`,
    // Brackets, bars and semicolons are not among them: they can mark a box.
    // A semicolon after a figure separates; after a word it may ask (Greek).
    String.raw`(?<gap>[\s.,!/=+\p{Pd}]+|(?<=\d\s?(?:[€$£]|eur|ευρω)?);)`,
    String.raw`(?<other>.)`,
  ].join("|"),
  "gu",
);

/** The currencies a sign or word may stand for. */
export const CURRENCIES: Record<string, string[]> = {
  "€": ["EUR"],
  eur: ["EUR"],
  euro: ["EUR"],
  euros: ["EUR"],
  ευρω: ["EUR"],
  $: ["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN"],
  usd: ["USD"],
  "£": ["GBP"],
  gbp: ["GBP"],
  chf: ["CHF"],
};

/** Lower case, without accents. */
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

type Lexeme =
  | { type: "word" | "date" | "sign"; text: string }
  | { type: "mask" | "colon" | "percent" | "other" }
  | { type: "num"; written: string; negative: boolean };

/** A dash before or behind a number is money going back. */
const DASH_BEFORE = /[\p{Pd}\u2212]\s?[€$£]?\s?$/u;
const DASH_AFTER = /^\s?[€$£]?[\p{Pd}\u2212]/u;

function lex(text: string): Lexeme[] {
  return [...text.matchAll(LEXEME)].flatMap((match): Lexeme[] => {
    const { date, percent, number, sign, mask, word, colon, other } =
      match.groups!;
    if (date) return [{ type: "date", text: date }];
    if (percent) return [{ type: "percent" }];
    if (number) {
      const negative =
        DASH_BEFORE.test(text.slice(0, match.index)) ||
        DASH_AFTER.test(text.slice(match.index + number.length));
      return [{ type: "num", written: number, negative }];
    }
    if (word && /^x{2,}$/.test(word)) return [{ type: "mask" }];
    if (word && word in CURRENCIES) return [{ type: "sign", text: word }];
    if (word) return [{ type: "word", text: word }];
    if (sign) return [{ type: "sign", text: sign }];
    if (mask) return [{ type: "mask" }];
    if (colon) return [{ type: "colon" }];
    return other ? [{ type: "other" }] : [];
  });
}

const isDecimal = (written: string) => /[.,]\d{2}$/.test(written);

/** The numbers that are money: two decimals, or else a currency beside them. */
function moneyAt(lexemes: Lexeme[]): Set<number> {
  const money = new Set<number>();
  const taken = new Set<number>();
  const claim = (at: number) => {
    const sign = [at - 1, at + 1].find(
      (i) => lexemes[i]?.type === "sign" && !taken.has(i),
    );
    if (sign !== undefined) taken.add(sign);
    return sign !== undefined;
  };
  // The decimal amounts claim their currency first.
  for (const decimals of [true, false]) {
    lexemes.forEach((lexeme, at) => {
      if (lexeme.type !== "num" || isDecimal(lexeme.written) !== decimals) {
        return;
      }
      if (claim(at) || decimals) money.add(at);
    });
  }
  return money;
}

export type Token =
  | {
      kind: WordKind | "mask" | "colon" | "percent" | "unknown";
    }
  | { kind: "date"; text: string }
  | { kind: "num"; written: string; money: boolean; negative: boolean };

function phraseAt(lexemes: Lexeme[], at: number) {
  return PHRASES.find(({ words }) =>
    words.every((word, i) => {
      const lexeme = lexemes[at + i];
      return lexeme?.type === "word" && lexeme.text === word;
    }),
  );
}

/** A number stands next to the sign, a colon at most between them. */
function besideNumber(lexemes: Lexeme[], at: number): boolean {
  return [-1, 1].some((step) => {
    const next = lexemes[at + step];
    const found = next?.type === "colon" ? lexemes[at + 2 * step] : next;
    return found?.type === "num";
  });
}

/** The quote as tokens, and the currencies it names. */
export function scan(quote: string) {
  const lexemes = lex(plain(quote));
  const money = moneyAt(lexemes);
  const tokens: Token[] = [];
  const signs: string[] = [];
  for (let at = 0; at < lexemes.length; at++) {
    const lexeme = lexemes[at];
    if (lexeme.type === "num") {
      const { written, negative } = lexeme;
      tokens.push({ kind: "num", written, negative, money: money.has(at) });
    } else if (lexeme.type === "word") {
      const phrase = phraseAt(lexemes, at);
      tokens.push({ kind: phrase?.kind ?? "unknown" });
      at += (phrase?.words.length ?? 1) - 1;
    } else if (lexeme.type === "date") {
      tokens.push({ kind: "date", text: lexeme.text });
    } else if (lexeme.type === "sign") {
      signs.push(lexeme.text);
      // A currency without its number is an empty field.
      if (!besideNumber(lexemes, at)) tokens.push({ kind: "unknown" });
    } else {
      tokens.push({ kind: lexeme.type === "other" ? "unknown" : lexeme.type });
    }
  }
  return { tokens, signs };
}

const MONTH_PATTERNS = MONTH_NAMES.map((names) => new RegExp(`^(?:${names})$`));

/** Day, month and, when written, year of a date. */
function partsOf(date: string) {
  const words = date.match(/\p{L}+/gu) ?? [];
  const figures = (date.match(/\d+/g) ?? []).map(Number);
  const name = words.find((word) => word !== "de");
  if (name) {
    const month = MONTH_PATTERNS.findIndex((pattern) => pattern.test(name));
    const [day, year] = figures;
    return { day, month: (month % 12) + 1, year };
  }
  if (/^\d{4}-/.test(date)) {
    return { year: figures[0], month: figures[1], day: figures[2] };
  }
  const [first, second, last] = figures;
  // Day first, unless only the other order makes a month.
  const [day, month] = second > 12 ? [second, first] : [first, second];
  return { day, month, year: last < 100 ? 2000 + last : last };
}

/** The moment of a day that exists, or null. */
function dayOf(year: number, month: number, day: number): number | null {
  const at = new Date(Date.UTC(year, month - 1, day));
  const exists = at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
  return exists ? at.getTime() : null;
}

/**
 * A time is no date. A date after the reading day cannot be a payment made,
 * nor can a day that does not exist. Without a year, the nearest one is meant.
 */
export function isNoPastDay(date: string, today: Date): boolean {
  if (date.includes(":")) return false;
  const { day, month, year } = partsOf(date);
  const now = today.getTime();
  const thisYear = today.getUTCFullYear();
  const years = year ? [year] : [thisYear - 1, thisYear, thisYear + 1];
  const [nearest] = years
    .map((y) => dayOf(y, month, day))
    .filter((at) => at !== null)
    .sort((a, b) => Math.abs(a - now) - Math.abs(b - now));
  return nearest === undefined || nearest > now;
}
