import { and, eq } from "drizzle-orm";
import { expenseCategories, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSupportedCurrency } from "@/lib/currency";
import { ensureCategoriesSeeded } from "@/lib/expenses/category-seed";
import { getFxRateWithFallback } from "@/lib/fx";
import type { RowResult } from "./core/types";

type Row = RowResult<Record<string, unknown>>;

const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");

/** Every field of the row as text, so the error file keeps the whole row. */
function rawOf(data: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(data)
      .filter(([k, v]) => !k.startsWith("__") && v != null)
      .map(([k, v]) => [k, String(v)]),
  );
}

/**
 * Adds `__categoryId` and `__exchangeRate` to the rows of an expense import,
 * and fills in the organisation's currency when the file has none.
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
    .select({
      defaultCurrency: organisations.defaultCurrency,
      countryCode: organisations.countryCode,
    })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const base = (org?.defaultCurrency ?? "EUR").toUpperCase();

  // The default categories are created on first use elsewhere in the app.
  await ensureCategoriesSeeded(orgId, org?.countryCode ?? null);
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

  // One lookup at a time: a big file must not hit the rate service in parallel.
  const rates = new Map<string, string | null>();
  const currencyOf = (r: { data: Record<string, unknown> }) =>
    String(r.data.currencyCode || base).toUpperCase();
  for (const r of rows) {
    if (r.kind === "blocked") continue;
    const currency = currencyOf(r);
    const key = `${currency}|${String(r.data.expenseDate)}`;
    if (currency === base || rates.has(key)) continue;
    rates.set(
      key,
      await lookupRate(currency, base, String(r.data.expenseDate)),
    );
  }

  return rows.map((r): Row => {
    if (r.kind === "blocked") return r;
    const { data } = r;
    const currency = currencyOf(r);
    const rate =
      currency === base
        ? "1.000000"
        : rates.get(`${currency}|${String(data.expenseDate)}`);
    if (!rate) {
      return {
        kind: "blocked",
        rowNumber: r.rowNumber,
        raw: rawOf(data),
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
