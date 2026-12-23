import { db as defaultDb } from "@/lib/db";
import type { Db } from "@opentab/db";
import { fxRateCache } from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";
import { getActiveFxProvider } from "../registry";
import { FX_PIVOT } from "../constants";
import { fmtDate } from "../cache/db-cache";

const log = createLogger("fx-prewarm-rates");

/** `date` is the ECB effective date (YYYY-MM-DD); it may lag today on weekends. */
export interface PrewarmResult {
  count: number;
  date: string;
  provider: string;
}

/**
 * Pre-warms the fx rate cache with ECB rates against EUR. Idempotent via ON
 * CONFLICT DO NOTHING, so concurrent runs are safe. Throws on provider failure
 * or an empty rates map (upstream outage).
 */
export async function runPrewarmRates(
  dbInstance: Db = defaultDb,
): Promise<PrewarmResult> {
  return prewarmRates(async (rows) => {
    await dbInstance.insert(fxRateCache).values(rows).onConflictDoNothing();
  });
}

/** Fetches the rates and hands the rows to `store`; the caller picks the connection. */
export async function prewarmRates(
  store: (rows: (typeof fxRateCache.$inferInsert)[]) => Promise<void>,
): Promise<PrewarmResult> {
  const provider = getActiveFxProvider();
  const today = new Date();
  const lookup = await provider.getRatesAgainstBase(today, FX_PIVOT);

  const rows = Object.entries(lookup.rates).map(([toCurrency, rate]) => ({
    date: fmtDate(lookup.effectiveDate),
    fromCurrency: FX_PIVOT,
    toCurrency,
    rate: rate.toFixed(9),
    source: provider.id,
  }));

  if (rows.length === 0) {
    throw new Error(
      `fx-prewarm-rates: provider ${provider.id} returned no rates`,
    );
  }

  await store(rows);
  const summary: PrewarmResult = {
    count: rows.length,
    date: fmtDate(lookup.effectiveDate),
    provider: provider.id,
  };
  log.info("prewarmed FX rates", { ...summary });
  return summary;
}
