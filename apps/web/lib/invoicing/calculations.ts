export interface LineItemInput {
  quantity: string;
  unitPrice: string;
  taxRate: string;
}

export interface LineTotalResult {
  netAmount: string;
  taxAmount: string;
  lineTotal: string;
}

export interface InvoiceTotalsResult {
  subtotal: string;
  taxAmount: string;
  total: string;
}

// Money is worked out in whole cents with BigInt, from the decimal strings, so
// a product such as 42.50 x 21% = 8.925 is exact and rounds to 8.93. Binary
// floats store 8.925 as 8.92499..., which rounded down. (No `0n` literals: the
// TypeScript target is ES2017.)

const ZERO = BigInt(0);
const TWO = BigInt(2);
const TEN = BigInt(10);
const HUNDRED = BigInt(100);

interface Decimal {
  /** The digits without the decimal point, signed. */
  units: bigint;
  /** Number of digits after the decimal point. */
  scale: number;
}

const DECIMAL_PREFIX = /^\s*([+-]?)(\d*)(?:\.(\d*))?/;

/** Reads a leading plain decimal such as "-42.50" (no exponent), or null. */
function parseDecimal(input: string): Decimal | null {
  const match = DECIMAL_PREFIX.exec(input);
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  if (whole === "" && fraction === "") return null;
  const units = BigInt(`${whole || "0"}${fraction}`);
  return { units: sign === "-" ? -units : units, scale: fraction.length };
}

/** num / den rounded half away from zero (so -8.925 gives -8.93). */
function divideHalfUp(num: bigint, den: bigint): bigint {
  const negative = num < ZERO !== den < ZERO;
  const absNum = num < ZERO ? -num : num;
  const absDen = den < ZERO ? -den : den;
  const quotient = (TWO * absNum + absDen) / (TWO * absDen);
  return negative ? -quotient : quotient;
}

const pow10 = (n: number): bigint => TEN ** BigInt(n);

/** Rounds a decimal to whole cents, half away from zero. */
function toCents({ units, scale }: Decimal): bigint {
  return divideHalfUp(units * HUNDRED, pow10(scale));
}

function formatCents(cents: bigint): string {
  const abs = cents < ZERO ? -cents : cents;
  const text = abs.toString().padStart(3, "0");
  const sign = cents < ZERO ? "-" : "";
  return `${sign}${text.slice(0, -2)}.${text.slice(-2)}`;
}

interface LineCents {
  net: bigint;
  tax: bigint;
  total: bigint;
}

/** Null when a value is not a number (the result then reads "NaN"). */
function lineCents(input: {
  quantity: string;
  unitPrice: string;
  taxRate: string;
  usesInclusiveTax: boolean;
}): LineCents | null {
  const qty = parseDecimal(input.quantity);
  const price = parseDecimal(input.unitPrice);
  const rate = parseDecimal(input.taxRate);
  if (!qty || !price || !rate) return null;

  // quantity x unit price, to the cent
  const amount = toCents({
    units: qty.units * price.units,
    scale: qty.scale + price.scale,
  });
  // 100% as a count of the rate's own units
  const hundred = HUNDRED * pow10(rate.scale);

  if (input.usesInclusiveTax) {
    const net = divideHalfUp(amount * hundred, hundred + rate.units);
    return { net, tax: amount - net, total: amount };
  }

  const tax = divideHalfUp(amount * rate.units, hundred);
  return { net: amount, tax, total: amount + tax };
}

export function calculateLineTotal(input: {
  quantity: string;
  unitPrice: string;
  taxRate: string;
  usesInclusiveTax: boolean;
}): LineTotalResult {
  const line = lineCents(input);
  if (!line) return { netAmount: "NaN", taxAmount: "NaN", lineTotal: "NaN" };
  return {
    netAmount: formatCents(line.net),
    taxAmount: formatCents(line.tax),
    lineTotal: formatCents(line.total),
  };
}

export function calculateInvoiceTotals(
  items: LineItemInput[],
  usesInclusiveTax: boolean,
): InvoiceTotalsResult {
  let subtotal = ZERO;
  let taxAmount = ZERO;

  for (const item of items) {
    const line = lineCents({ ...item, usesInclusiveTax });
    if (!line) return { subtotal: "NaN", taxAmount: "NaN", total: "NaN" };
    subtotal += line.net;
    taxAmount += line.tax;
  }

  return {
    subtotal: formatCents(subtotal),
    taxAmount: formatCents(taxAmount),
    total: formatCents(subtotal + taxAmount),
  };
}
