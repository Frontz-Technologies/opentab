import type { CountryProvider } from "./types";

/**
 * Checks the shape a registry relies on and returns the provider unchanged:
 * an upper-case code of two to four letters, one default VAT rate or none, unique
 * integration kinds.
 */
export function defineCountry<P extends CountryProvider>(provider: P): P {
  if (!/^[A-Z]{2,4}$/.test(provider.code)) {
    throw new Error(
      `Country code "${provider.code}" is not upper-case letters`,
    );
  }
  const defaults = provider.vatRates.filter((r) => r.isDefault).length;
  if (defaults > 1) {
    throw new Error(`${provider.code}: more than one default VAT rate`);
  }
  const kinds = new Set<string>();
  for (const { kind } of provider.integrations) {
    if (kinds.has(kind)) {
      throw new Error(`${provider.code}: integration kind "${kind}" twice`);
    }
    kinds.add(kind);
  }
  return provider;
}
