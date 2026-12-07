/**
 * Formats a decimal-string amount for display in the given locale. With no
 * currency, or a code `Intl` does not know, the plain amount is returned
 * (followed by the code when there is one), so a bad code never throws.
 */
export function formatMoney(
  amount: string,
  currency: string | null,
  locale: string,
): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return amount;
  if (!currency) return amount;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(value);
  } catch {
    return `${amount} ${currency}`;
  }
}
