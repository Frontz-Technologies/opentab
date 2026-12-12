/** Refusal codes of the credit-note checks. Client-safe: no database imports. */
export const CREDIT_CHECK_CODE = {
  EXCEEDS_INVOICE: "CREDIT_EXCEEDS_INVOICE",
  CLIENT_MISMATCH: "CREDIT_CLIENT_MISMATCH",
  CURRENCY_MISMATCH: "CREDIT_CURRENCY_MISMATCH",
  CHANGED: "CREDIT_NOTE_CHANGED",
} as const;

export type CreditCheckCode =
  (typeof CREDIT_CHECK_CODE)[keyof typeof CREDIT_CHECK_CODE];

export function isCreditCheckCode(value: unknown): value is CreditCheckCode {
  return Object.values<unknown>(CREDIT_CHECK_CODE).includes(value);
}
