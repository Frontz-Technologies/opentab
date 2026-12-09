import { and, eq } from "drizzle-orm";
import { expenseCategories, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { ensureCategoriesSeeded } from "@/lib/expenses";
import { resolveRates } from "./resolve-rates";
import type { RowResult } from "./core/types";

type Row = RowResult<Record<string, unknown>>;

const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");

/**
 * Adds `__categoryId` and `__exchangeRate` to the rows of an expense import,
 * and fills in the organisation's currency when the file has none.
 *
 * The category is the org's own category whose code (else name) equals the
 * file's value, ignoring case; an unknown value leaves the expense
 * uncategorised. The rate comes from `resolveRates`.
 */
export async function resolveExpenseRows(
  orgId: string,
  rows: Row[],
  // The file's own rows, so a refused row goes to the error file as uploaded.
  fileRows: Record<string, string>[],
  noRateText: (currency: string, base: string, date: string) => string,
): Promise<Row[]> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));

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

  const priced = await resolveRates(
    orgId,
    rows,
    fileRows,
    "expenseDate",
    noRateText,
  );
  return priced.map((r): Row => {
    if (r.kind === "blocked") return r;
    // Either column may hold the code or the name.
    const wanted = [r.data.categoryCode, r.data.categoryName].map(lower);
    const categoryId =
      wanted.map((w) => byCode.get(w) ?? byName.get(w)).find(Boolean) ?? null;
    return { ...r, data: { ...r.data, __categoryId: categoryId } };
  });
}
