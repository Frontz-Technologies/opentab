import { DE } from "./proof-words/de";
import { EL } from "./proof-words/el";
import { EN } from "./proof-words/en";
import { ES } from "./proof-words/es";
import type { ProofWords } from "./proof-words/types";

/**
 * The small grammar a proof quote must be written in. A statement ("paid") or
 * a way of paying with its amount shows a payment; anything the grammar does
 * not know makes it no proof. The safe side is always "not paid": a missed
 * proof costs one click, a wrong one hides a debt.
 */

const LANGUAGES = [EN, EL, ES, DE];

type WordKind = Exclude<keyof ProofWords, "months">;
type Token =
  | { kind: WordKind | "date" | "mask" | "unknown" }
  | { kind: "num"; written: string; money: boolean; negative: boolean };

const KINDS = [
  "paid",
  "method",
  "brand",
  "card",
  "change",
  "total",
  "due",
  "open",
  "approval",
  "ending",
  "neutral",
  "onDate",
  "withMethod",
] as const;

/** Longest first, so "balance due" is read before "balance". */
const PHRASES = LANGUAGES.flatMap((language) =>
  KINDS.flatMap((kind) =>
    language[kind].map((phrase) => ({ kind, words: phrase.split(" ") })),
  ),
).sort((a, b) => b.words.length - a.words.length);

const MONTH = `(?:${LANGUAGES.flatMap((l) => l.months).join("|")})(?!\\p{L})`;
const DATE = [
  String.raw`\d{1,2}([./-])\d{1,2}\2\d{2,4}`,
  String.raw`\d{4}-\d{2}-\d{2}`,
  String.raw`\d{1,2}:\d{2}(?::\d{2})?`,
  String.raw`\d{1,2}\.?\s+(?:de\s+)?${MONTH}(?:\s+(?:de\s+)?\d{4})?`,
  String.raw`${MONTH}\s+\d{1,2}(?!\d),?(?:\s+\d{4})?`,
].join("|");

/** What a quote is made of. Whatever matches none of these is `other`. */
const LEXEME = new RegExp(
  [
    String.raw`(?<date>(?<![\d./-])(?:${DATE})(?![\d/:-]))`,
    String.raw`(?<number>\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,']\d+)*)`,
    String.raw`(?<sign>[€$£])`,
    String.raw`(?<mask>[*•#]+)`,
    String.raw`(?<word>\p{L}+)`,
    String.raw`(?<gap>[\s.,:;!()[\]|/=+–—-]+)`,
    String.raw`(?<other>.)`,
  ].join("|"),
  "gu",
);
const CURRENCY_WORD = /^(?:ευρω|euros?|eur|usd|gbp|chf)$/;

/** Lower case, without accents. */
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

type Lexeme =
  | { type: "word"; text: string }
  | { type: "sign" | "date" | "mask" | "other" }
  | { type: "num"; written: string; negative: boolean };

function lex(text: string): Lexeme[] {
  return [...text.matchAll(LEXEME)].flatMap((match): Lexeme[] => {
    const { date, number, sign, mask, word, other } = match.groups!;
    const end = match.index + match[0].length;
    if (date) return [{ type: "date" }];
    if (number) {
      // A minus sign, before or behind, is money going back.
      const negative =
        /-\s?$/.test(text.slice(0, match.index)) || text[end] === "-";
      return [{ type: "num", written: number, negative }];
    }
    if (word && CURRENCY_WORD.test(word)) return [{ type: "sign" }];
    if (word && /^x{2,}$/.test(word)) return [{ type: "mask" }];
    if (word) return [{ type: "word", text: word }];
    if (sign) return [{ type: "sign" }];
    if (mask) return [{ type: "mask" }];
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

function phraseAt(lexemes: Lexeme[], at: number) {
  return PHRASES.find(({ words }) =>
    words.every((word, i) => {
      const lexeme = lexemes[at + i];
      return lexeme?.type === "word" && lexeme.text === word;
    }),
  );
}

function tokensOf(quote: string): Token[] {
  const lexemes = lex(plain(quote));
  const money = moneyAt(lexemes);
  const tokens: Token[] = [];
  for (let at = 0; at < lexemes.length; at++) {
    const lexeme = lexemes[at];
    if (lexeme.type === "num") {
      const { written, negative } = lexeme;
      tokens.push({ kind: "num", written, negative, money: money.has(at) });
    } else if (lexeme.type === "word") {
      const phrase = phraseAt(lexemes, at);
      tokens.push({ kind: phrase?.kind ?? "unknown" });
      at += (phrase?.words.length ?? 1) - 1;
    } else if (lexeme.type === "date" || lexeme.type === "mask") {
      tokens.push({ kind: lexeme.type });
    } else if (lexeme.type === "other") {
      tokens.push({ kind: "unknown" });
    }
  }
  return tokens;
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

/** A kind of word that the amounts beside it belong to. */
const LABELS = [
  "paid",
  "method",
  "brand",
  "card",
  "change",
  "total",
  "due",
  "open",
] as const;
type Label = (typeof LABELS)[number];
const isLabel = (kind: string): kind is Label =>
  (LABELS as readonly string[]).includes(kind);
const isWay = (kind: string | undefined) =>
  kind === "method" || kind === "brand" || kind === "card";

type Reading = {
  labels: Label[];
  amounts: Record<Label, number[]>;
  /** Digits taken for a reference without a mask: they need an amount beside them. */
  bareDigits: boolean;
};

/**
 * True when a bare number can only be a reference: the last four of a card, or
 * an approval code of four digits or more.
 */
function isReference(written: string, before: Token[]): boolean {
  if (!/^\d{4,}$/.test(written)) return false;
  const previous = before.at(-1)?.kind;
  if (previous === "approval") return true;
  const marked = previous === "mask" || previous === "ending";
  return written.length === 4 && (marked || isWay(previous));
}

/** A connector stands only before what it connects. */
function connects(token: Token, next: Token | undefined): boolean {
  if (token.kind === "onDate") return next?.kind === "date";
  if (token.kind === "withMethod") return isWay(next?.kind);
  return true;
}

/** Every amount under its label, or null when the quote is outside the grammar. */
function read(quote: string): Reading | null {
  const tokens = tokensOf(quote);
  const reading: Reading = {
    labels: [],
    amounts: {
      paid: [],
      method: [],
      brand: [],
      card: [],
      change: [],
      total: [],
      due: [],
      open: [],
    },
    bareDigits: false,
  };
  /** Amounts written before the first label. */
  const leading: number[] = [];
  for (const [at, token] of tokens.entries()) {
    if (token.kind === "unknown" || !connects(token, tokens[at + 1])) {
      return null;
    }
    if (isLabel(token.kind)) {
      reading.labels.push(token.kind);
      reading.amounts[token.kind].push(...leading.splice(0));
    } else if (token.kind === "num") {
      const before = tokens.slice(0, at);
      if (!token.money) {
        if (!isReference(token.written, before)) return null;
        const previous = before.at(-1)?.kind;
        reading.bareDigits ||= previous !== "mask" && previous !== "ending";
        continue;
      }
      const cents = centsOf(token.written);
      if (cents === null || token.negative) return null;
      const label = reading.labels.at(-1);
      (label ? reading.amounts[label] : leading).push(cents);
    }
  }
  return leading.length ? null : reading;
}

/** Two card schemes, or two ways listed side by side, are a list of what is taken. */
function listsWays(quote: string): boolean {
  const kinds = tokensOf(quote)
    .map((token) => token.kind)
    .filter((kind) => isWay(kind) || isLabel(kind) || kind === "num");
  return kinds.some((kind, at) => {
    const next = kinds[at + 1];
    if (!isWay(kind) || !isWay(next)) return false;
    const pair = [kind, next].sort().join();
    return pair !== "brand,card";
  });
}

const sum = (amounts: number[]) => amounts.reduce((a, b) => a + b, 0);
const has = (reading: Reading, ...labels: Label[]) =>
  labels.some((label) => reading.labels.includes(label));

/** A label that needs its figure has one. */
const complete = (reading: Reading) =>
  (["change", "due", "open"] as const).every(
    (label) => !has(reading, label) || reading.amounts[label].length > 0,
  );

/** The amounts agree with a total of `due` cents. */
function addsUp(reading: Reading, total: number): boolean {
  const { paid, method, brand, card, change, total: totals } = reading.amounts;
  const tender = [...method, ...brand, ...card];
  if ([...paid, ...totals].some((amount) => amount !== total)) return false;
  if (tender.length === 0) return change.length === 0;
  return sum(tender) - sum(change) === total;
}

/**
 * True when the quote shows a payment of `total` and the words that ask for
 * money (`demand`, "" when there are none) are settled by it. With no total
 * only the words are checked: such a quote is shown, and pays nothing.
 */
export function quoteShowsPayment(
  quote: string,
  demand: string,
  total: string | null,
): boolean {
  const proof = read(quote);
  const asked = read(demand);
  if (!proof || !asked || !complete(proof) || !complete(asked)) return false;
  // A demand may only repeat the sum to pay, or say that nothing is open.
  if (has(asked, "paid", "method", "brand", "card", "change")) return false;

  const tender = [
    ...proof.amounts.method,
    ...proof.amounts.brand,
    ...proof.amounts.card,
  ];
  const stated = has(proof, "paid");
  if (!stated && (tender.length === 0 || listsWays(quote))) return false;
  const amounts = Object.values(proof.amounts).flat();
  if (amounts.length === 0 && proof.bareDigits) return false;

  if ([...proof.amounts.open, ...asked.amounts.open].some((a) => a !== 0)) {
    return false;
  }
  const due = total === null ? null : Math.round(Number(total) * 100);
  const toPay = [...proof.amounts.due, ...asked.amounts.due];
  if (toPay.some((a) => a !== 0 && (a !== due || tender.length === 0))) {
    return false;
  }
  if (due === null) return !proof.amounts.paid.includes(0);
  return addsUp(proof, due);
}
