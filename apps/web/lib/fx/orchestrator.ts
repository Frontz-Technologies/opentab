import { inNoOrg } from "@/lib/tenancy";
import type { Db } from "@opentab/db";
import { getActiveFxProvider } from "./registry";
import {
  fmtDate,
  readCache,
  tryCrossRate,
  findRecentFallback,
  writeCache,
} from "./cache/db-cache";
import type { FxRate, FxResult } from "./types";
import type { SupportedCurrencyCode } from "@/lib/currency";

/**
 * Returns the FX rate for `date` from `from` to `to`. Order: direct cache, EUR
 * cross-rate, live provider. Stale fallback (FX_FALLBACK_WINDOW_DAYS) only
 * fires on provider error. Returns a discriminated outcome; never throws on a
 * missing rate.
 *
 * @example
 *   const r = await getFxRate(new Date("2026-01-15T00:00:00Z"), "EUR", "USD");
 *   if (r.kind === "Hit") use(r.value.rate);
 *   else if (r.kind === "StaleFallbackUsed") use(r.value.rate, { warnDays: r.daysStale });
 *   else displayError(r);
 */
export async function getFxRate(
  date: Date,
  from: SupportedCurrencyCode,
  to: SupportedCurrencyCode,
  dbInstance?: Db,
): Promise<FxResult> {
  if (from === to) {
    return {
      kind: "Hit",
      value: { rate: 1, effectiveDate: date, source: "identity" },
    };
  }

  const dateStr = fmtDate(date);

  // Rates belong to no organisation; no scope stays open around the provider.
  const scope = { base: dbInstance };
  const cached = await inNoOrg(
    async (db) =>
      (await readCache(db, dateStr, from, to)) ??
      (await tryCrossRate(db, dateStr, from, to)),
    { ...scope, readOnly: true },
  );
  if (cached) {
    return {
      kind: "Hit",
      value: { rate: cached.rate, effectiveDate: date, source: cached.source },
    };
  }

  const provider = getActiveFxProvider();
  let providerError: string | null = null;
  try {
    const lookup = await provider.getRate(date, from, to);
    await inNoOrg(
      (db) =>
        writeCache(
          db,
          lookup.effectiveDate,
          from,
          to,
          lookup.rate,
          provider.id,
        ),
      scope,
    );
    return {
      kind: "Hit",
      value: {
        rate: lookup.rate,
        effectiveDate: lookup.effectiveDate,
        source: provider.id,
      },
    };
  } catch (err) {
    providerError = err instanceof Error ? err.message : String(err);
  }

  const fallback = await inNoOrg(
    (db) => findRecentFallback(db, date, from, to),
    { ...scope, readOnly: true },
  );
  if (fallback) {
    const daysStale = Math.max(
      0,
      Math.round((date.getTime() - fallback.date.getTime()) / 86_400_000),
    );
    return {
      kind: "StaleFallbackUsed",
      value: {
        rate: fallback.rate,
        effectiveDate: fallback.date,
        source: `stale:${fallback.source}`,
      },
      daysStale,
    };
  }

  if (providerError) {
    if (/timeout|aborted/i.test(providerError)) {
      return { kind: "ProviderTimeout", detail: providerError };
    }
    return { kind: "ProviderBadResponse", detail: providerError };
  }
  return { kind: "NoRateAvailable" };
}

/**
 * Returns the rate or throws; use getFxRate to handle stale fallbacks and
 * specific error variants.
 */
export async function getFxRateWithFallback(
  date: Date,
  from: SupportedCurrencyCode,
  to: SupportedCurrencyCode,
  dbInstance?: Db,
): Promise<FxRate & { staleFallback: boolean; staleFallbackDate?: Date }> {
  const result = await getFxRate(date, from, to, dbInstance);
  if (result.kind === "Hit") {
    return { ...result.value, staleFallback: false };
  }
  if (result.kind === "StaleFallbackUsed") {
    return {
      ...result.value,
      staleFallback: true,
      staleFallbackDate: result.value.effectiveDate,
    };
  }
  const detail =
    result.kind === "ProviderBadResponse" || result.kind === "ProviderTimeout"
      ? `: ${result.detail ?? "no detail"}`
      : "";
  throw new Error(
    `getFxRate: no rate available for ${from}→${to} on ${fmtDate(date)} (${result.kind}${detail})`,
  );
}
