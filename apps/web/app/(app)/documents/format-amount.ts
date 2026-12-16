import { formatMoney } from "@/lib/currency";
import type { FormatMoneyOptions } from "@/lib/currency";

/**
 * A stored decimal-string amount for the documents lists, through the shared
 * money formatter. With no currency, a non-numeric amount or a code `Intl`
 * does not know, the plain amount is returned (with the code when there is
 * one), so a bad value never throws.
 */
export function formatAmount(
  amount: string,
  currency: string | null,
  numberFormat?: FormatMoneyOptions["numberFormat"],
): string {
  const value = Number(amount);
  if (!Number.isFinite(value) || !currency) return amount;
  try {
    return formatMoney(value, currency.toUpperCase(), { numberFormat });
  } catch {
    return `${amount} ${currency}`;
  }
}
