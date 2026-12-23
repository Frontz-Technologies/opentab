import { calculateLineTotal } from "@/lib/invoicing/calculations";
import { toAmount } from "@/lib/validation/money";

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

// Whole cents as bigint, like lib/invoicing/calculations.ts. A tolerance is a
// count of half-cents and ten-thousandths, so it is kept in W units per cent:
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
  const priced = calculateLineTotal({
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    taxRate: "0",
    usesInclusiveTax: false,
  }).lineTotal;
  const amount = units(priced, 2);
  if (quantity === null || amount === null) return null;
  const weight = abs(quantity) > QUANTITY_UNIT ? abs(quantity) : QUANTITY_UNIT;
  const rate = line.taxRate === null ? null : units(line.taxRate, 2);
  if (rate === null) {
    return { amount, vatInside: null, vatOnTop: null, weight, rate };
  }
  const on = (usesInclusiveTax: boolean) =>
    units(
      calculateLineTotal({
        quantity: "1",
        unitPrice: priced,
        taxRate: line.taxRate ?? "0",
        usesInclusiveTax,
      }).taxAmount,
      2,
    );
  return {
    amount,
    vatInside: on(true),
    vatOnTop: on(false),
    weight,
    rate,
  };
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
  const sum = (pick: (r: Row) => bigint) =>
    rows.reduce((acc, r) => acc + pick(r), ZERO);

  const gross = sum((r) => r.amount);
  if (gross === ZERO) return "unclear";

  const rated = rows.every((r) => r.rate !== null);
  const weights = sum((r) => r.weight);
  const rateWeights = rated ? sum((r) => r.weight * (r.rate ?? ZERO)) : ZERO;
  const addedVat = rated ? sum((r) => r.vatOnTop ?? ZERO) : null;
  const addedPrinted = addedVat ?? vat;
  const exclusiveTotal = addedPrinted === null ? null : gross + addedPrinted;

  // 0.02 + 0.005 per unit of weight, as W units per cent
  const tolInclusive = BigInt(2) * W + QUANTITY_UNIT * weights;
  const tolExclusive = rated ? tolInclusive + rateWeights : tolInclusive;
  const tolVat =
    BigInt(2) * W + (W / BigInt(2)) * BigInt(rows.length) + rateWeights;

  const fits = (a: bigint, b: bigint, tol: bigint) => abs(a - b) * W <= tol;

  let vatHint: PriceBasis = "unclear";
  if (rated && vat !== null) {
    const inside = fits(
      sum((r) => r.vatInside ?? ZERO),
      vat,
      tolVat,
    );
    const onTop = fits(addedVat ?? ZERO, vat, tolVat);
    if (inside !== onTop) vatHint = inside ? "inclusive" : "exclusive";
  }
  let netHint: PriceBasis = "unclear";
  if (net !== null && vat !== null) {
    const isNet = fits(gross, net, tolInclusive);
    const isGross = fits(gross, net + vat, tolInclusive);
    if (isNet !== isGross) netHint = isGross ? "inclusive" : "exclusive";
  }

  let pick: PriceBasis = "unclear";
  if (total !== null) {
    let inclusive = fits(gross, total, tolInclusive);
    let exclusive =
      exclusiveTotal !== null && fits(exclusiveTotal, total, tolExclusive);
    // Without rates, a wide tolerance may only confirm a total that matches.
    if (
      exclusiveTotal === null &&
      inclusive &&
      gross !== total &&
      tolInclusive > (abs(total) * W) / BigInt(100)
    ) {
      inclusive = false;
    }
    if (vatHint === "inclusive") exclusive = false;
    if (vatHint === "exclusive") inclusive = false;
    if (inclusive && exclusive) {
      if (gross === exclusiveTotal || gross === total) pick = "inclusive";
      else if (exclusiveTotal === total) pick = "exclusive";
    } else if (inclusive) {
      pick = "inclusive";
    } else if (exclusive) {
      pick = "exclusive";
    }
  }

  if (pick !== "unclear") {
    return vatHint === "unclear" && netHint !== "unclear" && netHint !== pick
      ? "unclear"
      : pick;
  }
  return netHint !== "unclear" && (vatHint === "unclear" || vatHint === netHint)
    ? netHint
    : "unclear";
}
