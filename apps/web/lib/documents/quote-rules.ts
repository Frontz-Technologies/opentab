import { DE } from "./proof-words/de";
import { EL } from "./proof-words/el";
import { EN } from "./proof-words/en";
import { ES } from "./proof-words/es";
import type { ProofWords } from "./proof-words/types";

/**
 * The small grammar a proof quote must be written in. A statement ("paid"), a
 * way of paying with its amount, or an approved card slip shows a payment;
 * anything the grammar does not know makes it no proof. The safe side is always
 * "not paid": a missed proof costs one click, a wrong one hides a debt.
 */

const LANGUAGES = [EN, EL, ES, DE];

const KINDS = [
  "paid",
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
  "ending",
  "neutral",
  "onDate",
  "withMethod",
] as const satisfies readonly Exclude<keyof ProofWords, "months">[];
type WordKind = (typeof KINDS)[number];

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
    String.raw`(?<gap>[\s.,!/=+\p{Pd}]+)`,
    String.raw`(?<other>.)`,
  ].join("|"),
  "gu",
);

/** The currencies a sign or word may stand for. */
const CURRENCIES: Record<string, string[]> = {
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

type Token =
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

/** The quote as tokens, and the currencies it names. */
function scan(quote: string) {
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
    } else {
      tokens.push({ kind: lexeme.type === "other" ? "unknown" : lexeme.type });
    }
  }
  return { tokens, signs };
}

const MONTH_PATTERNS = MONTH_NAMES.map((names) => new RegExp(`^(?:${names})$`));

/** Day, month and year of a date as written; a missing year is `year`. */
function partsOf(date: string, year: number) {
  const words = date.match(/\p{L}+/gu) ?? [];
  const figures = (date.match(/\d+/g) ?? []).map(Number);
  const name = words.find((word) => word !== "de");
  if (name) {
    const month = MONTH_PATTERNS.findIndex((pattern) => pattern.test(name));
    const [day, written = year] = figures;
    return { day, month: (month % 12) + 1, year: written };
  }
  if (/^\d{4}-/.test(date)) {
    return { year: figures[0], month: figures[1], day: figures[2] };
  }
  const [first, second, last] = figures;
  // Day first, unless only the other order makes a month.
  const [day, month] = second > 12 ? [second, first] : [first, second];
  return { day, month, year: last < 100 ? 2000 + last : last };
}

/** A time is no date. A date after the reading day cannot be a payment made. */
function isAhead(date: string, today: Date): boolean {
  if (date.includes(":")) return false;
  const { day, month, year } = partsOf(date, today.getUTCFullYear());
  if (month < 1 || month > 12 || day < 1 || day > 31) return true;
  return Date.UTC(year, month - 1, day) > today.getTime();
}

/** The ways an amount is written that have one reading. */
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

/** A kind of word that the amounts after it belong to. */
const LABELS = [
  "paid",
  "method",
  "given",
  "brand",
  "card",
  "change",
  "total",
  "due",
  "open",
  "ignored",
] as const;
type Label = (typeof LABELS)[number];
const isLabel = (kind: string): kind is Label =>
  (LABELS as readonly string[]).includes(kind);
const isWay = (kind: string | undefined) =>
  kind === "method" || kind === "given" || kind === "brand" || kind === "card";

/** A card number or approval code: four digits or more, after its mark. */
function isReference(written: string, previous: string | undefined): boolean {
  if (previous === "response") return written === "00";
  if (!/^\d{4,}$/.test(written)) return false;
  if (previous === "authCode" || previous === "approved") return true;
  if (previous === "reference") return true;
  const marked = previous === "mask" || previous === "ending";
  return written.length === 4 && (marked || isWay(previous));
}

type Around = {
  token: Token;
  previous: Token["kind"] | undefined;
  next: Token | undefined;
  today: Date;
};

const isFour = (token: Token | undefined) =>
  token?.kind === "num" && /^\d{4}$/.test(token.written);

/** Some words and marks stand only before, or after, certain others. */
const PLACES: Partial<Record<Token["kind"], (at: Around) => boolean>> = {
  unknown: () => false,
  date: ({ token, today }) =>
    token.kind === "date" && !isAhead(token.text, today),
  onDate: ({ next }) => next?.kind === "date",
  withMethod: ({ next }) => isWay(next?.kind),
  ending: ({ next }) => next?.kind === "mask" || isFour(next),
  mask: ({ previous }) =>
    isWay(previous) || previous === "ending" || previous === "mask",
  percent: ({ previous }) => previous === "ignored",
  // After "paid:" comes how much, when or how: never nothing or a heading.
  colon: ({ previous, next }) =>
    previous !== "paid" ||
    ["num", "date", "onDate", "withMethod"].includes(next?.kind ?? "") ||
    isWay(next?.kind),
};

const fits = (tokens: Token[], at: number, today: Date) =>
  PLACES[tokens[at].kind]?.({
    token: tokens[at],
    previous: tokens[at - 1]?.kind,
    next: tokens[at + 1],
    today,
  }) ?? true;

type Reading = {
  labels: Label[];
  amounts: Record<Label, number[]>;
  /** How many amounts each way of paying got, in the order named. */
  ways: number[];
  /** An amount before any word: it counts as a total. */
  loose: boolean;
  /** Digits taken for a reference without a mask: they need an amount beside them. */
  bareDigits: boolean;
  /** The words of an approved card transaction. */
  slip: boolean;
  signs: string[];
};

/** A card scheme and the word "card" name one way of paying. */
const isPair = (a: string | null, b: string) =>
  (a === "brand" && b === "card") || (a === "card" && b === "brand");

function marksSlip(tokens: Token[]): boolean {
  const kinds = tokens.map((token) => token.kind);
  // A code is a number that is no money.
  const coded = (before: WordKind) =>
    tokens.some((token, at) => {
      const next = tokens[at + 1];
      return token.kind === before && next?.kind === "num" && !next.money;
    });
  return (
    kinds.includes("slip") ||
    coded("authCode") ||
    coded("approved") ||
    (kinds.includes("approved") && coded("reference"))
  );
}

/** Every amount under its label, or null when the quote is outside the grammar. */
function read(quote: string, today: Date): Reading | null {
  const { tokens, signs } = scan(quote);
  const reading: Reading = {
    labels: [],
    amounts: {
      paid: [],
      method: [],
      given: [],
      brand: [],
      card: [],
      change: [],
      total: [],
      due: [],
      open: [],
      ignored: [],
    },
    ways: [],
    loose: false,
    bareDigits: false,
    slip: marksSlip(tokens),
    signs,
  };
  /** Amounts written before the first label. */
  const leading: number[] = [];
  let way: string | null = null;
  const take = (label: Label, cents: number[]) => {
    reading.amounts[label].push(...cents);
    if (isWay(label)) reading.ways[reading.ways.length - 1] += cents.length;
  };
  const name = (label: Label) => {
    reading.labels.push(label);
    if (!isWay(label)) way = null;
    else if (isPair(way, label)) way = null;
    else {
      way = label;
      reading.ways.push(0);
    }
    take(label, leading.splice(0));
  };
  for (const [at, token] of tokens.entries()) {
    if (!fits(tokens, at, today)) return null;
    if (isLabel(token.kind)) name(token.kind);
    if (token.kind !== "num") continue;
    const previous = tokens[at - 1]?.kind;
    if (!token.money) {
      if (!isReference(token.written, previous)) return null;
      const marked = previous === "mask" || previous === "ending";
      reading.bareDigits ||= !marked && previous !== "response";
      continue;
    }
    const cents = centsOf(token.written);
    if (cents === null || token.negative) return null;
    const label = reading.labels.at(-1);
    if (label) take(label, [cents]);
    else leading.push(cents);
  }
  reading.loose = leading.length > 0;
  reading.amounts.total.push(...leading);
  return reading;
}

const sum = (amounts: number[]) => amounts.reduce((a, b) => a + b, 0);
const has = (reading: Reading, ...labels: Label[]) =>
  labels.some((label) => reading.labels.includes(label));

/** A label that needs its figure has one. */
const complete = (reading: Reading, ...labels: Label[]) =>
  labels.every(
    (label) => !has(reading, label) || reading.amounts[label].length > 0,
  );

/** A demand may only repeat the sum to pay, or say that nothing is open. */
function isSettleable(asked: Reading, demand: string): boolean {
  if (!demand) return true;
  const { tokens } = scan(demand);
  const allowed = ["due", "open", "total", "num", "colon"];
  return (
    asked.labels.length > 0 &&
    !asked.loose &&
    complete(asked, "due", "open", "total") &&
    tokens.every((token) => allowed.includes(token.kind))
  );
}

/** The ways of paying and their amounts say what was handed over. */
function tenderOf({ amounts }: Reading): number[] | null {
  const { method, given, brand, card, total } = amounts;
  const ways = [...method, ...brand, ...card];
  if (given.length === 0) return ways;
  // What was given may repeat a way of paying: it is counted once.
  const repeats = ways.every((a) => given.includes(a) || total.includes(a));
  return repeats ? given : null;
}

/** An approved card transaction with its one amount and no card named to hold it. */
const isSlip = (proof: Reading, tender: number[]) =>
  proof.slip &&
  tender.length === 0 &&
  !has(proof, "paid", "change", "given") &&
  proof.amounts.total.length === 1;

/** One amount for each way of paying, or one way named beside "paid" or a slip. */
const oneAmountEach = (ways: number[], mayBeBare: boolean) =>
  ways.every((count) => count === 1) ||
  (mayBeBare && ways.length === 1 && ways[0] === 0);

type Paper = {
  /** The total of the file, when it could be read. */
  total: string | null;
  currency: string | null;
  /** The reading day. */
  today: Date;
};

/** The quote names a payment: it says so, or carries a tender or a card slip. */
function namesPayment(proof: Reading, tender: number[]): boolean {
  const stated = has(proof, "paid");
  const slip = isSlip(proof, tender);
  if (!stated && !slip && tender.length === 0) return false;
  if (!oneAmountEach(proof.ways, stated || slip)) return false;
  const amounts = Object.values(proof.amounts).flat();
  return amounts.length > 0 || !proof.bareDigits;
}

/** Every amount of the quote and of the demand agrees with `due` cents. */
function amountsAgree(
  proof: Reading,
  asked: Reading,
  tender: number[],
  due: number | null,
): boolean {
  const open = [...proof.amounts.open, ...asked.amounts.open];
  if (open.some((a) => a !== 0)) return false;
  const { paid, change, total } = proof.amounts;
  const settled =
    tender.length > 0 || isSlip(proof, tender) || paid.includes(due ?? -1);
  const toPay = [...proof.amounts.due, ...asked.amounts.due];
  if (toPay.some((a) => a !== 0 && (a !== due || !settled))) return false;
  if (due === null) return !paid.includes(0);

  const sums = [...paid, ...total, ...asked.amounts.total];
  if (sums.some((amount) => amount !== due)) return false;
  if (tender.length === 0) return change.length === 0;
  return sum(tender) - sum(change) === due;
}

/**
 * True when the quote shows a payment of `total` and the words that ask for
 * money (`demand`, "" when there are none) are settled by it. With no total
 * only the words are checked: such a quote is shown, and pays nothing.
 */
export function quoteShowsPayment(
  quote: string,
  demand: string,
  { total, currency, today }: Paper,
): boolean {
  const proof = read(quote, today);
  const asked = read(demand, today);
  if (!proof || !asked || !isSettleable(asked, demand)) return false;
  if (!complete(proof, "change", "due", "open")) return false;
  const booked = currency ?? "EUR";
  const signs = [...proof.signs, ...asked.signs];
  if (!signs.every((sign) => CURRENCIES[sign].includes(booked))) return false;

  const tender = tenderOf(proof);
  if (tender === null || !namesPayment(proof, tender)) return false;
  const due = total === null ? null : Math.round(Number(total) * 100);
  return amountsAgree(proof, asked, tender, due);
}
