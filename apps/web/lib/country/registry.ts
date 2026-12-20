import type { CountryHost, CountryProvider } from "@opentab/country-kit";

export interface CountryRegistry {
  /** The provider for a code, or undefined when none is registered. */
  get(code: string): CountryProvider | undefined;
  all(): CountryProvider[];
}

/**
 * Builds the registry from a list of providers and hands each its host. Throws
 * on a repeated country code or integration kind.
 */
export function createCountryRegistry(
  countries: CountryProvider[],
  hostFor: (provider: CountryProvider) => CountryHost,
): CountryRegistry {
  const byCode = new Map<string, CountryProvider>();
  const kinds = new Map<string, string>();
  for (const country of countries) {
    if (byCode.has(country.code)) {
      throw new Error(`Country ${country.code} is registered twice`);
    }
    for (const { kind } of country.integrations) {
      const owner = kinds.get(kind);
      if (owner) {
        throw new Error(
          `Integration kind "${kind}" is declared by ${owner} and ${country.code}`,
        );
      }
      kinds.set(kind, country.code);
    }
    byCode.set(country.code, country);
  }
  for (const country of byCode.values()) country.init?.(hostFor(country));
  return {
    get: (code) => byCode.get(code),
    all: () => [...byCode.values()],
  };
}
