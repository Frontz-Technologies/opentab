import type { CountryProvider } from "@opentab/country-kit";
import { greeceProvider } from "./providers/greece";

/**
 * A country is added here, with its package as a dependency of apps/web, and its
 * zone in client.ts. Nothing else in core names a country package.
 * Loaders, so no provider is read while the import graph is still loading.
 */
export const COUNTRIES: Array<() => CountryProvider> = [() => greeceProvider];
