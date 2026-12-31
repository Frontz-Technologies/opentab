import { and, eq } from "drizzle-orm";
import { expenseCategories } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { ensureCategoriesSeeded } from "@/lib/expenses";
import type { RowResult } from "./core/types";

type Row = RowResult<Record<string, unknown>>;

const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");

/**
 * Adds __categoryId to expense import rows: the org's category code (else
 * name), case-insensitive; unknown stays uncategorised.
 */
export async function resolveExpenseRows(
  db: Db,
  orgId: string,
  countryCode: string,
  rows: Row[],
): Promise<Row[]> {
  // The default categories are created on first use elsewhere in the app.
  await ensureCategoriesSeeded(orgId, countryCode, db);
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

  return rows.map((r): Row => {
    if (r.kind === "blocked") return r;
    // Either column may hold the code or the name.
    const wanted = [r.data.categoryCode, r.data.categoryName].map(lower);
    const categoryId =
      wanted.map((w) => byCode.get(w) ?? byName.get(w)).find(Boolean) ?? null;
    return { ...r, data: { ...r.data, __categoryId: categoryId } };
  });
}
