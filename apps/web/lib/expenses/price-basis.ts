import { Money } from "@/lib/books/client";
import { toAmount } from "@/lib/validation";

export type PriceBasis = "inclusive" | "exclusive" | "unclear";

interface BasisLine {
  quantity: string;
  unitPrice: string;
  /** The rate read from the document: null when it shows none, never a default. */
  taxRate: string | null;
}

export interface PriceBasisInput {
  lines: readonly BasisLine[];
  totalAmount: string | null;
  netAmount: string | null;
  vatAmount: string | null;
}

// Whole cents as bigint. Tolerances are
// kept in W units per cent, so they stay whole numbers:
// W = 2 x 10^8 makes 0.5 x quantity (4 decimals) x rate (2 decimals, in %)
// a whole number. Nothing is rounded and nothing is a float.
const W = BigInt(200_000_000);
const QUANTITY_UNIT = BigInt(10_000);
const ZERO = BigInt(0);

const abs = (n: bigint) => (n < ZERO ? -n : n);

/** "12.34" or "-2" as an integer count of 10^-scale, or null. */
function units(text: string, scale: number): bigint | null {
  const m = /^\s*([+-]?)(\d+)(?:\.(\d*))?\s*$/.exec(text);
  if (!m) return null;
  const fraction = m[3] ?? "";
  if (fraction.length > scale) return null;
  const n = BigInt(m[2] + fraction.padEnd(scale, "0"));
  return m[1] === "-" ? -n : n;
}

/** A printed amount in cents, or null when it is missing or not a plain amount. */
function printedCents(text: string | null): bigint | null {
  const plain = toAmount(text);
  return plain === "" ? null : units(plain, 2);
}

interface Row {
  /** round(quantity x price) in cents */
  amount: bigint;
  /** VAT contained in `amount`, and VAT added on top of it; null without a rate */
  vatInside: bigint | null;
  vatOnTop: bigint | null;
  /** max(1, |quantity|) in 10^-4, the rate in 10^-2 percent or null */
  weight: bigint;
  rate: bigint | null;
}

function rowOf(line: BasisLine): Row | null {
  const quantity = units(line.quantity, 4);
  if (quantity === null || units(line.unitPrice, 6) === null) return null;
  const priced = new Money(line.quantity.trim())
    .times(line.unitPrice.trim())
    .toFixed(2);
  const amount = units(priced, 2);
  if (amount === null) return null;
  const weight = abs(quantity) > QUANTITY_UNIT ? abs(quantity) : QUANTITY_UNIT;
  const rate = line.taxRate === null ? null : units(line.taxRate, 2);
  if (rate === null) {
    return { amount, vatInside: null, vatOnTop: null, weight, rate };
  }
  /** The VAT of `priced` at this rate, inside it or on top of it. */
  const vatOf = (inside: boolean) => {
    const gross = new Money(priced);
    const percent = new Money(line.taxRate ?? "0").plus(100);
    const vat = inside
      ? gross.minus(gross.times(100).div(percent).toFixed(2))
      : gross.times(line.taxRate ?? "0").div(100);
    return units(vat.toFixed(2), 2);
  };
  return {
    amount,
    vatInside: vatOf(true),
    vatOnTop: vatOf(false),
    weight,
    rate,
  };
}

/** What the lines add up to, with the tolerances the rounding of prices allows. */
interface Measure {
  gross: bigint;
  /** gross plus VAT: from the rates, else the printed VAT; null when neither */
  exclusiveTotal: bigint | null;
  /** VAT contained in the prices, and VAT added on top; null without every rate */
  vatInside: bigint | null;
  vatOnTop: bigint | null;
  tolInclusive: bigint;
  tolExclusive: bigint;
  tolVat: bigint;
}

function measure(rows: readonly Row[], printedVat: bigint | null): Measure {
  const sum = (pick: (r: Row) => bigint) =>
    rows.reduce((acc, r) => acc + pick(r), ZERO);
  const gross = sum((r) => r.amount);
  const rated = rows.every((r) => r.rate !== null);
  const rateWeights = rated ? sum((r) => r.weight * (r.rate ?? ZERO)) : ZERO;
  const vatOnTop = rated ? sum((r) => r.vatOnTop ?? ZERO) : null;
  const added = vatOnTop ?? printedVat;
  // 0.02 + 0.005 per unit of quantity, as W units per cent
  const tolInclusive = BigInt(2) * W + QUANTITY_UNIT * sum((r) => r.weight);
  return {
    gross,
    exclusiveTotal: added === null ? null : gross + added,
    vatInside: rated ? sum((r) => r.vatInside ?? ZERO) : null,
    vatOnTop,
    tolInclusive,
    tolExclusive: tolInclusive + rateWeights,
    tolVat: BigInt(2) * W + (W / BigInt(2)) * BigInt(rows.length) + rateWeights,
  };
}

const fits = (a: bigint, b: bigint, tol: bigint) => abs(a - b) * W <= tol;

/** Exactly one of two readings fits: that one, else no hint. */
function hintOf(inclusiveFits: boolean, exclusiveFits: boolean): PriceBasis {
  if (inclusiveFits === exclusiveFits) return "unclear";
  return inclusiveFits ? "inclusive" : "exclusive";
}

/** The printed VAT says whether the prices contain it or not. */
function vatHintOf(m: Measure, vat: bigint | null): PriceBasis {
  if (m.vatInside === null || m.vatOnTop === null || vat === null) {
    return "unclear";
  }
  return hintOf(
    fits(m.vatInside, vat, m.tolVat),
    fits(m.vatOnTop, vat, m.tolVat),
  );
}

/** The printed net and VAT say it: the prices are the net, or net plus VAT. */
function netHintOf(m: Measure, net: bigint | null, vat: bigint | null) {
  if (net === null || vat === null) return "unclear";
  return hintOf(
    fits(m.gross, net + vat, m.tolInclusive),
    fits(m.gross, net, m.tolInclusive),
  );
}

/** The basis whose total the printed total matches, under the VAT hint. */
function pickByTotal(
  m: Measure,
  total: bigint,
  vatHint: PriceBasis,
): PriceBasis {
  const { gross, exclusiveTotal } = m;
  let inclusive = fits(gross, total, m.tolInclusive);
  let exclusive =
    exclusiveTotal !== null && fits(exclusiveTotal, total, m.tolExclusive);
  // Without VAT to add, a wide tolerance may only confirm an exact total.
  if (
    exclusiveTotal === null &&
    gross !== total &&
    m.tolInclusive * BigInt(100) > abs(total) * W
  ) {
    inclusive = false;
  }
  if (vatHint === "inclusive") exclusive = false;
  if (vatHint === "exclusive") inclusive = false;
  if (inclusive && exclusive) {
    if (gross === exclusiveTotal || gross === total) return "inclusive";
    return exclusiveTotal === total ? "exclusive" : "unclear";
  }
  if (inclusive) return "inclusive";
  return exclusive ? "exclusive" : "unclear";
}

/**
 * Whether the prices on a read document already contain VAT. The caller turns
 * "Prices include VAT" on for `inclusive`, off for `exclusive` and leaves it
 * alone for `unclear`. Lines with a rate are compared with the printed total,
 * net and VAT; a difference that the rounding of unit prices can explain fits.
 */
export function decidePriceBasis(input: PriceBasisInput): PriceBasis {
  const total = printedCents(input.totalAmount);
  const net = printedCents(input.netAmount);
  const vat = printedCents(input.vatAmount);

  if (input.lines.length === 0) {
    return total !== null && total > ZERO ? "inclusive" : "unclear";
  }
  const rows: Row[] = [];
  for (const line of input.lines) {
    const row = rowOf(line);
    if (!row) return "unclear";
    rows.push(row);
  }
  const m = measure(rows, vat);
  if (m.gross === ZERO) return "unclear";
  // Both totals are equal (every rate is 0) yet VAT is printed: the rate was
  // misread, so only the printed net and VAT can say what the prices are.
  if (m.exclusiveTotal === m.gross && vat !== null && vat !== ZERO) {
    return netHintOf(m, net, vat);
  }

  const vatHint = vatHintOf(m, vat);
  const netHint = netHintOf(m, net, vat);
  const pick = total === null ? "unclear" : pickByTotal(m, total, vatHint);
  if (pick !== "unclear") {
    const netContradicts = netHint !== "unclear" && netHint !== pick;
    return vatHint === "unclear" && netContradicts ? "unclear" : pick;
  }
  const vatAllows = vatHint === "unclear" || vatHint === netHint;
  return vatAllows ? netHint : "unclear";
}
