import { formatMoney, formatNumber } from "@/lib/currency";
import type { FormatMoneyOptions } from "@/lib/currency";
import type { SourceChange } from "@/lib/documents";

/**
 * A stored decimal-string amount for the documents lists, through the shared
 * money formatter. With no currency the number is written without a symbol;
 * a non-numeric amount or a code `Intl` does not know is returned plain (with
 * the code when there is one), so a bad value never throws.
 */
export function formatAmount(
  amount: string,
  currency: string | null,
  numberFormat?: FormatMoneyOptions["numberFormat"],
): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return amount;
  if (!currency) return formatNumber(value, numberFormat);
  try {
    return formatMoney(value, currency.toUpperCase(), { numberFormat });
  } catch {
    return `${amount} ${currency}`;
  }
}

/** The `useSource` prop of a row: the amounts to send back, and the same formatted for the dialog; null when the action would refuse. */
export function sourceChangeProp(
  change: SourceChange | null,
  currency: string | null,
  numberFormat?: FormatMoneyOptions["numberFormat"],
): { change: SourceChange; shown: SourceChange } | null {
  return change
    ? { change, shown: formatSourceChange(change, currency, numberFormat) }
    : null;
}

/** The amounts of a "Use myDATA values" change, formatted for the confirm dialog. */
export function formatSourceChange(
  change: SourceChange,
  currency: string | null,
  numberFormat?: FormatMoneyOptions["numberFormat"],
): SourceChange {
  const show = (v: string) => formatAmount(v, currency, numberFormat);
  return {
    expenseTotal: show(change.expenseTotal),
    expenseVat: show(change.expenseVat),
    recordTotal: show(change.recordTotal),
    recordVat: show(change.recordVat),
  };
}
