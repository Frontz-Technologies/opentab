import type { CountryProvider } from "@opentab/country-kit";
import { greeceProvider } from "./providers/greece";

/**
 * The one registration point: a country is added here, with its package as a
 * dependency of apps/web. Nothing else in core names a country package.
 * Loaders, so no provider is read while the import graph is still loading.
 */
export const COUNTRIES: Array<() => CountryProvider> = [() => greeceProvider];
