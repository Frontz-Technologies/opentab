import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSupportedCurrency } from "@/lib/currency";
import { getFxRateWithFallback } from "@/lib/fx";
import type { RowResult } from "./core/types";

type Row = RowResult<Record<string, unknown>>;

/**
 * Adds currencyCode and __exchangeRate to import rows. Rate is 1 for the org
 * currency; no usable rate blocks the row. __rateBase is the organisation
 * currency the rate was taken against.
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
      data: {
        ...r.data,
        currencyCode: currency,
        __exchangeRate: rate,
        __rateBase: base,
      },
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
