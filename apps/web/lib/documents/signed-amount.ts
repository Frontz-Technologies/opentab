import { SOURCE_RECORD_KIND } from "./types";

const NUMERIC = /^[+-]?\d+(\.\d+)?$/;

/**
 * The sign a stored source amount shows with. A flag stores the amount
 * unsigned and the sign comes from the kind only: a credit note shows
 * `-|amount|` (never doubled, no `-0.00`), every other kind shows the amount
 * as stored. An amount that older code stored signed stays correct.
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
