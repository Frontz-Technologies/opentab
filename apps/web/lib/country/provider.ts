import type { CountryProvider } from "@opentab/country-kit";
import { euProvider } from "./providers/eu";
import { internationalProvider } from "./providers/international";
import { COUNTRIES } from "./countries";
import { createCountryRegistry } from "./registry";

const registry = createCountryRegistry(COUNTRIES);

export function getCountryProvider(code: string): CountryProvider {
  return registry.get(code) ?? euProvider(code) ?? internationalProvider;
}
