/**
 * Currency rates: cache, cross-rate, provider, stale fallback.
 *
 * @example
 *   const result = await getFxRate(date, "EUR", "USD");
 *   if (result.kind === "Hit") use(result.value.rate);
 *
 *   // Throws when there is no rate:
 *   const rate = await getFxRateWithFallback(date, "EUR", "USD");
 */
export { getFxRate, getFxRateWithFallback } from "./orchestrator";
export { columnRate } from "./column-rate";
export { isCurrencySupported } from "./registry";

export { runPrewarmRates } from "./jobs/prewarm-rates";
export { runPruneCache } from "./jobs/prune-cache";

/** Active FX provider for settings UIs; rate fetching uses getFxRate. */
export { getActiveFxProvider } from "./registry";
export type { FxProvider } from "./provider";
