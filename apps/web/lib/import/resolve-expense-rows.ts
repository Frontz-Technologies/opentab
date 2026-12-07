import { and, eq } from "drizzle-orm";
import { expenseCategories, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSupportedCurrency } from "@/lib/currency";
import { getFxRateWithFallback } from "@/lib/fx";
import type { RowResult } from "./core/types";

type Row = RowResult<Record<string, unknown>>;

const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");

/**
 * Adds `__categoryId` and `__exchangeRate` to the rows of an expense import.
 *
 * The category is the org's own category whose code (else name) equals the
 * file's value, ignoring case; an unknown value leaves the expense
 * uncategorised. The rate is the one the rest of the app stores: 1 when the
 * row is in the org's currency, else the rate for the expense date from
 * `getFxRateWithFallback`. A row with no usable rate is blocked, so it never
 * lands with a wrong rate.
 */
export async function resolveExpenseRows(
  orgId: string,
  rows: Row[],
): Promise<Row[]> {
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const base = (org?.defaultCurrency ?? "EUR").toUpperCase();

  const categories = await db
    .select({
      id: expenseCategories.id,
      code: expenseCategories.code,
      name: expenseCategories.name,
    })
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.orgId, orgId),
        eq(expenseCategories.active, true),
      ),
    );
  const byCode = new Map(categories.map((c) => [lower(c.code), c.id]));
  const byName = new Map(categories.map((c) => [lower(c.name), c.id]));

  const rates = new Map<string, Promise<string | null>>();
  const rateFor = (currency: string, date: string) => {
    if (currency === base) return Promise.resolve("1.000000");
    const key = `${currency}|${date}`;
    let rate = rates.get(key);
    if (!rate) {
      rate = lookupRate(currency, base, date);
      rates.set(key, rate);
    }
    return rate;
  };

  return Promise.all(
    rows.map(async (r): Promise<Row> => {
      if (r.kind === "blocked") return r;
      const { data } = r;
      const currency = String(data.currencyCode ?? "EUR").toUpperCase();
      const rate = await rateFor(currency, String(data.expenseDate));
      if (rate === null) {
        return {
          kind: "blocked",
          rowNumber: r.rowNumber,
          raw: {
            expenseDate: String(data.expenseDate),
            total: String(data.total),
            currencyCode: currency,
          },
          messages: [
            `currencyCode: no exchange rate from ${currency} to ${base} for ${String(data.expenseDate)}.`,
          ],
        };
      }
      const categoryId =
        byCode.get(lower(data.categoryCode)) ??
        byName.get(lower(data.categoryName)) ??
        null;
      return {
        ...r,
        data: {
          ...data,
          currencyCode: currency,
          __exchangeRate: rate,
          __categoryId: categoryId,
        },
      };
    }),
  );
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
