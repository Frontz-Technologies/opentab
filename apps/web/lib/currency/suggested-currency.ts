import type { SupportedCurrencyCode } from "./supported";

export const SUGGESTED_CURRENCY = {
  AT: "EUR",
  BE: "EUR",
  BG: "EUR",
  HR: "EUR",
  CY: "EUR",
  EE: "EUR",
  FI: "EUR",
  FR: "EUR",
  DE: "EUR",
  GR: "EUR",
  IE: "EUR",
  IT: "EUR",
  LV: "EUR",
  LT: "EUR",
  LU: "EUR",
  MT: "EUR",
  NL: "EUR",
  PT: "EUR",
  SK: "EUR",
  SI: "EUR",
  ES: "EUR",
  CZ: "CZK",
  DK: "DKK",
  HU: "HUF",
  PL: "PLN",
  RO: "RON",
  SE: "SEK",
  NO: "NOK",
  IS: "ISK",
  CH: "CHF",
  GB: "GBP",
} as const satisfies Record<string, SupportedCurrencyCode>;

/** What a form pre-selects. Never write it: the person confirms the currency. */
export function suggestedCurrency(
  country: string,
): SupportedCurrencyCode | null {
  return Object.hasOwn(SUGGESTED_CURRENCY, country)
    ? SUGGESTED_CURRENCY[country as keyof typeof SUGGESTED_CURRENCY]
    : null;
}
