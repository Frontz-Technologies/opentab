const CREDIT = "credit_note";

const NUMERIC = /^[+-]?\d+(\.\d+)?$/;

/**
 * The sign a stored source amount shows with. A credit note shows a minus,
 * whatever sign the stored value has (never doubled); every other kind is
 * unchanged.
 */
export function signedAmount(kind: string | null, amount: string): string;
export function signedAmount(
  kind: string | null,
  amount: string | null,
): string | null;
export function signedAmount(
  kind: string | null,
  amount: string | null,
): string | null {
  if (amount === null) return null;
  if (kind !== CREDIT || !NUMERIC.test(amount)) return amount;
  const unsigned = amount.replace(/^[+-]/, "");
  return /^[0.]*$/.test(unsigned) ? unsigned : `-${unsigned}`;
}
