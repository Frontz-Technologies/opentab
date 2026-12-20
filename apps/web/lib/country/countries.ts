import type { CountryProvider } from "@opentab/country-kit";
import { greeceProvider } from "./providers/gr";

/**
 * The one registration point: a country is added here, with its package as a
 * dependency of apps/web. Nothing else in core names a country package.
 */
export const COUNTRIES: CountryProvider[] = [greeceProvider];
