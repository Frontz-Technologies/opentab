import Decimal from "decimal.js";

/** The only decimal.js constructor in the app: half up, 40 digits. */
export const Money = Decimal.clone({
  precision: 40,
  rounding: Decimal.ROUND_HALF_UP,
});

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

export const isKnownCurrency = (currency: string): boolean =>
  CURRENCIES.has(currency.toUpperCase());

/** ISO minor units of a currency, capped at 2 (EN 16931 BR-DEC); "" is a preview that has no currency yet: two. */
export function minorUnits(currency: string): number {
  const code = currency.toUpperCase();
  if (code === "") return 2;
  if (!isKnownCurrency(code)) {
    throw new RangeError(`Unknown currency: ${currency}`);
  }
  const digits = new Intl.NumberFormat("en", {
    style: "currency",
    currency: code,
  }).resolvedOptions().maximumFractionDigits;
  return Math.min(2, digits ?? 2);
}

/** Rounds half up to the currency's minor units; always 2 fraction digits. */
export function roundAmount(x: Decimal.Value, currency: string): string {
  return new Money(x)
    .toDecimalPlaces(minorUnits(currency), Decimal.ROUND_HALF_UP)
    .toFixed(2);
}

/** Exact sum of decimal strings, 2 decimals. */
export function sumAmounts(xs: string[]): string {
  return xs.reduce((sum, x) => sum.plus(x), new Money(0)).toFixed(2);
}
