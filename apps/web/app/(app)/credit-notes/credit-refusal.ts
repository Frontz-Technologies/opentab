import { CREDIT_CHECK_CODE, isCreditCheckCode } from "@/lib/config";
import { formatMoney } from "@/lib/currency";
import type { NumberFormat } from "@/lib/validation/money";

type Translate = (key: string, values: { amount: string }) => string;

/**
 * Message for a refused credit-note check, or null when `error` is something
 * else. `error` is a bare code (publish, send) or the form-action error object
 * `{ _: [code], remaining: [amount] }` (create, update).
 */
export function creditRefusalMessage(
  t: Translate,
  error: unknown,
  currency: string,
  numberFormat: NumberFormat,
  bareRemaining?: string,
): string | null {
  let code: unknown = error;
  let remaining = bareRemaining;
  if (error && typeof error === "object") {
    const fields = error as { _?: string[]; remaining?: string[] };
    code = fields._?.[0];
    remaining = fields.remaining?.[0];
  }
  if (!isCreditCheckCode(code)) return null;
  // Nothing left to credit: "you can still credit up to 0,00" would mislead.
  if (code === CREDIT_CHECK_CODE.EXCEEDS_INVOICE && !(Number(remaining) > 0)) {
    return t("creditErrors.CREDIT_FULLY_CREDITED", { amount: "" });
  }
  return t(`creditErrors.${code}`, {
    amount: formatMoney(Number(remaining ?? 0), currency, { numberFormat }),
  });
}
