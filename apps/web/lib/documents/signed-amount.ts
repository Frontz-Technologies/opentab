import { SOURCE_RECORD_KIND } from "./types";

const NUMERIC = /^[+-]?\d+(\.\d+)?$/;

/**
 * Sign comes from the kind, not the stored amount: a credit note shows
 * -|amount| (never doubled, no -0.00), every other kind shows it as stored.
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
  if (kind !== SOURCE_RECORD_KIND.CREDIT_NOTE || !NUMERIC.test(amount)) {
    return amount;
  }
  const unsigned = amount.replace(/^[+-]/, "");
  return /^[0.]*$/.test(unsigned) ? unsigned : `-${unsigned}`;
}
