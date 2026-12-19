/** FX rate result types — what `getFxRate` resolves to. */

export interface FxRate {
  /** The rate as a number (e.g. 1.08 for EUR→USD on 2026-01-15). */
  rate: number;
  /**
   * The actual ECB business date the rate is from. May differ from the
   * caller-supplied date when the requested day was a weekend / holiday.
   */
  effectiveDate: Date;
  /** Provider id or stale-cache breadcrumb (e.g. "frankfurter", "stale:frankfurter"). */
  source: string;
}

/** Returned when cache, cross-rate, provider, and stale fallback all fail. */
export type FxError =
  | { kind: "ProviderTimeout"; detail?: string }
  | { kind: "ProviderBadResponse"; detail: string }
  | { kind: "NoRateAvailable" };

/**
 * Hit: fresh rate. StaleFallbackUsed: provider failed, so the most-recent cached
 * rate within 7 days is returned; daysStale is business days behind the date.
 */
export type FxResult =
  | { kind: "Hit"; value: FxRate }
  | { kind: "StaleFallbackUsed"; value: FxRate; daysStale: number }
  | FxError;
