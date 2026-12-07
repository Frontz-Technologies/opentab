// `lib/validation` has no index.ts yet; the separator rules live only there.
// eslint-disable-next-line boundaries/dependencies
import { localizeSeparators, type NumberFormat } from "@/lib/validation/money";

const formatters = new Map<string, Intl.NumberFormat>();

/**
 * Money as text, with the user's separator convention. Whole units when
 * `compact` (chart labels), cents otherwise.
 */
export function formatMoney(
  amount: number,
  currency: string,
  numberFormat: NumberFormat = "eu",
  compact = false,
): string {
  const key = `${currency}|${compact}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en", {
      style: "currency",
      currency,
      minimumFractionDigits: compact ? 0 : 2,
      maximumFractionDigits: compact ? 0 : 2,
    });
    formatters.set(key, f);
  }
  return localizeSeparators(f.format(amount), numberFormat);
}
