import { Money } from "@/lib/books";
import { CURRENCIES, isNoPastDay, scan, type Token } from "./quote-tokens";

/**
 * The small grammar a proof quote must be written in. A statement ("paid"), a
 * way of paying with its amount, or an approved card slip shows a payment;
 * anything the grammar does not know makes it no proof. The safe side is always
 * "not paid": a missed proof costs one click, a wrong one hides a debt.
 */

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
] as const;
type Label = (typeof LABELS)[number];
const isLabel = (kind: string): kind is Label =>
  (LABELS as readonly string[]).includes(kind);
const WAYS = ["method", "given", "brand", "card", "cardPayment", "wallet"];
const isWay = (kind: string | undefined) => WAYS.includes(kind ?? "");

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
  tokens: Token[];
  at: number;
  token: Token;
  previous: Token["kind"] | undefined;
  next: Token | undefined;
  today: string;
};

const isFour = (token: Token | undefined) =>
  token?.kind === "num" && /^\d{4}$/.test(token.written);
const isMoney = (token: Token | undefined) =>
  token?.kind === "num" && token.money;

/** The token that follows, past a colon or a rate. */
const after = (tokens: Token[], at: number) =>
  tokens
    .slice(at + 1)
    .find((token) => token.kind !== "colon" && token.kind !== "percent");

const isZero = (token: Token | undefined) =>
  token?.kind === "num" && centsOf(token.written) === 0;

/**
 * "Paid" before another heading is an empty field, and so is "amount paid"
 * with nothing behind it.
 */
function fillsPaid({ tokens, at, previous }: Around): boolean {
  const next = after(tokens, at);
  if (["total", "ignored"].includes(next?.kind ?? "")) return false;
  // Before a sum to pay, only one that says nothing is left.
  if (next?.kind === "due") return isZero(after(tokens, tokens.indexOf(next)));
  const heading = previous === "total" && tokens[at - 2]?.kind !== "num";
  return !heading || next?.kind === "num";
}

/** "VAT 24.00 paid" speaks of the tax, not of the bill. */
function followsTax({ tokens, at }: Around): boolean {
  const before = tokens.slice(0, at);
  const label = before.findLast((token) => isLabel(token.kind));
  return label?.kind === "ignored" && isMoney(before.at(-1));
}

/** Some words and marks stand only before, or after, certain others. */
const PLACES: Partial<Record<Token["kind"], (at: Around) => boolean>> = {
  unknown: () => false,
  date: ({ token, today }) =>
    token.kind === "date" && !isNoPastDay(token.text, today),
  onDate: ({ next }) => next?.kind === "date",
  datePaid: ({ tokens, at }) => after(tokens, at)?.kind === "date",
  withMethod: ({ next }) => isWay(next?.kind),
  heading: ({ tokens, at }) => isWay(after(tokens, at)?.kind),
  ending: ({ next }) => next?.kind === "mask" || isFour(next),
  mask: ({ previous }) =>
    isWay(previous) || previous === "ending" || previous === "mask",
  percent: ({ previous }) => previous === "ignored",
  // A tax or net sum says nothing, so it must be about its own figure.
  ignored: ({ tokens, at }) => isMoney(after(tokens, at)),
  paid: (at) => fillsPaid(at) && !followsTax(at),
  paidAlone: (at) => {
    const next = after(at.tokens, at.at)?.kind;
    return next !== "withMethod" && !isWay(next) && !followsTax(at);
  },
  // After "paid:" comes how much, when or how: never nothing or a heading.
  colon: ({ previous, next }) =>
    !["paid", "paidAlone"].includes(previous ?? "") ||
    ["num", "date", "onDate", "withMethod"].includes(next?.kind ?? "") ||
    isWay(next?.kind),
};

const fits = (tokens: Token[], at: number, today: string) =>
  PLACES[tokens[at].kind]?.({
    tokens,
    at,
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

/** Words that name one way of paying together: a scheme, "card", a wallet. */
const PAIRS = [
  "brand card",
  "brand cardPayment",
  "brand wallet",
  "card wallet",
  "cardPayment wallet",
];
const isPair = (a: string | null, b: string) =>
  a !== null && PAIRS.includes([a, b].sort().join(" "));

/** A card named with its number masked, as only a terminal prints it. */
const namesMaskedCard = (tokens: Token[]) =>
  tokens.some((token, at) => {
    const mask = tokens[at + 1]?.kind;
    if (!isWay(token.kind) || (mask !== "mask" && mask !== "ending")) {
      return false;
    }
    return isFour(tokens.slice(at + 2).find(({ kind }) => kind !== "mask"));
  });

/** An approval followed by its code: a number that is no money. */
const hasApprovalCode = (tokens: Token[]) =>
  tokens.some(({ kind }) => kind === "approved" || kind === "authCode") &&
  tokens.some((token, at) => {
    const next = tokens[at + 1];
    const introduces = ["approved", "authCode", "reference"];
    return (
      introduces.includes(token.kind) && next?.kind === "num" && !next.money
    );
  });

/**
 * A card slip: an approved transaction, an approval and a mark only a terminal
 * prints, or a masked card with an approval code.
 */
function marksSlip(tokens: Token[]): boolean {
  const has = (...wanted: Token["kind"][]) =>
    tokens.some(({ kind }) => wanted.includes(kind));
  if (has("invoice")) return false;
  if (has("slip")) return true;
  if (namesMaskedCard(tokens) && hasApprovalCode(tokens)) return true;
  return (
    has("approved", "authCode") && has("terminal", "cardPayment", "response")
  );
}

/** Every amount under its label, or null when the quote is outside the grammar. */
function read(quote: string, today: string): Reading | null {
  const { tokens, signs } = scan(quote);
  const reading: Reading = {
    labels: [],
    amounts: {
      paid: [],
      cardPayment: [],
      wallet: [],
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
    if (token.kind === "datePaid" || token.kind === "paidAlone") name("paid");
    if (isLabel(token.kind)) name(token.kind);
    if (token.kind !== "num") continue;
    const previous = tokens[at - 1]?.kind;
    if (!token.money) {
      if (!isReference(token.written, previous)) return null;
      // Under "paid", digits after a card scheme are the card's last four.
      const marked =
        previous === "mask" ||
        previous === "ending" ||
        (previous === "brand" && reading.labels.includes("paid"));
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
  const { method, given, brand, card, cardPayment, wallet, total } = amounts;
  const ways = [...method, ...brand, ...card, ...cardPayment, ...wallet];
  if (given.length === 0) return ways;
  // Money handed over says something only beside its change or the total.
  if (amounts.change.length === 0 && total.length === 0) return null;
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
  today: string;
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
  // A sign agrees with the booked currency; with none known, it cannot.
  const signs = [...proof.signs, ...asked.signs];
  if (!signs.every((sign) => CURRENCIES[sign].includes(currency ?? ""))) {
    return false;
  }

  const tender = tenderOf(proof);
  if (tender === null || !namesPayment(proof, tender)) return false;
  const due = total === null ? null : new Money(total).times(100).toNumber();
  return amountsAgree(proof, asked, tender, due);
}
