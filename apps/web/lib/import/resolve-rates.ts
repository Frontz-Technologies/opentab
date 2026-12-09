import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSupportedCurrency } from "@/lib/currency";
import { getFxRateWithFallback } from "@/lib/fx";
import type { RowResult } from "./core/types";

type Row = RowResult<Record<string, unknown>>;

/**
 * Adds `currencyCode` and `__exchangeRate` to the rows of an import.
 *
 * A row with no currency gets the organisation's. The rate is the one the rest
 * of the app stores: 1 when the row is in the org's currency, else the rate for
 * the date in `row.data[dateField]` from `getFxRateWithFallback`. A row with
 * no usable rate is blocked, so it never lands with a wrong rate.
 */
export async function resolveRates(
  orgId: string,
  rows: Row[],
  // The file's own rows, so a refused row goes to the error file as uploaded.
  fileRows: Record<string, string>[],
  dateField: string,
  noRateText: (currency: string, base: string, date: string) => string,
): Promise<Row[]> {
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const base = (org?.defaultCurrency ?? "EUR").toUpperCase();

  // One lookup at a time: a big file must not hit the rate service in parallel.
  const rates = new Map<string, string | null>();
  const currencyOf = (r: { data: Record<string, unknown> }) =>
    String(r.data.currencyCode || base).toUpperCase();
  const dateOf = (r: { data: Record<string, unknown> }) =>
    String(r.data[dateField]);
  for (const r of rows) {
    if (r.kind === "blocked") continue;
    const currency = currencyOf(r);
    const key = `${currency}|${dateOf(r)}`;
    if (currency === base || rates.has(key)) continue;
    rates.set(key, await lookupRate(currency, base, dateOf(r)));
  }

  return rows.map((r): Row => {
    if (r.kind === "blocked") return r;
    const currency = currencyOf(r);
    const rate =
      currency === base ? "1.000000" : rates.get(`${currency}|${dateOf(r)}`);
    if (!rate) {
      return {
        kind: "blocked",
        rowNumber: r.rowNumber,
        raw: fileRows[r.rowNumber - 2] ?? {},
        messages: [noRateText(currency, base, dateOf(r))],
      };
    }
    return {
      ...r,
      data: { ...r.data, currencyCode: currency, __exchangeRate: rate },
    };
  });
}

async function lookupRate(
  currency: string,
  base: string,
  date: string,
): Promise<string | null> {
  if (!isSupportedCurrency(currency) || !isSupportedCurrency(base)) {
    return null;
  }
  try {
    const fx = await getFxRateWithFallback(
      new Date(`${date}T00:00:00Z`),
      currency,
      base,
    );
    return fx.rate.toFixed(6);
  } catch {
    return null;
  }
}
