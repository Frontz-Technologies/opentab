/**
 * Currency-rate lookups: cache → cross-rate → provider → stale fallback.
 * getFxRate returns a discriminated FxResult; getFxRateWithFallback throws.
 *
 * @example
 *   import { getFxRate, getFxRateWithFallback } from "@/lib/fx";
 *
 *   // Discriminated outcome:
 *   const result = await getFxRate(date, "EUR", "USD");
 *   if (result.kind === "Hit") use(result.value.rate);
 *
 *   // Legacy throw semantics (drop-in for the old getFxRate):
 *   const rate = await getFxRateWithFallback(date, "EUR", "USD");
 */
export { getFxRate, getFxRateWithFallback } from "./orchestrator";
export type { FxRate, FxResult, FxError } from "./types";
export { supportedCurrencies, isCurrencySupported } from "./registry";

export { prewarmRates, runPrewarmRates } from "./jobs/prewarm-rates";
export type { PrewarmResult } from "./jobs/prewarm-rates";
export { pruneCache, runPruneCache } from "./jobs/prune-cache";
export type { PruneResult } from "./jobs/prune-cache";

/** Active FX provider for settings UIs; rate fetching uses getFxRate. */
export { getActiveFxProvider } from "./registry";
export type { FxProvider } from "./provider";
