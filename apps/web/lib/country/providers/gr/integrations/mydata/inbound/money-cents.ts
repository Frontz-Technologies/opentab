// AADE amounts are decimal strings with at most 2 fraction digits. All sums
// are done on integer cents (BigInt) so they never drift and never pass
// through Number.

/** "12.5" -> 1250n. Input must already match the AADE amount pattern. */
export function toCents(amount: string): bigint {
  const m = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(amount);
  if (!m) throw new Error("Invalid amount");
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
}

/** 1250n -> "12.50". Negative values keep their sign. */
export function fromCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}
