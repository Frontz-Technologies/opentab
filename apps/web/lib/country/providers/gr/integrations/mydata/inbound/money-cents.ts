// AADE amounts are decimal strings with at most 2 fraction digits. All sums
// are done on integer cents (BigInt) so they never drift and never pass
// through Number. BigInt() calls, not literals: the TypeScript target here is
// below ES2020.

export const ZERO = BigInt(0);
export const ONE = BigInt(1);
const HUNDRED = BigInt(100);

/** "12.5" -> 1250. Input must already match the AADE amount pattern. */
export function toCents(amount: string): bigint {
  const m = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(amount);
  if (!m) throw new Error("Invalid amount");
  return BigInt(m[1]!) * HUNDRED + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
}

/** 1250 -> "12.50". Negative values keep their sign. */
export function fromCents(cents: bigint): string {
  const negative = cents < ZERO;
  const abs = negative ? -cents : cents;
  const whole = abs / HUNDRED;
  const frac = (abs % HUNDRED).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}
