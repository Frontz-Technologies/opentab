import { and, asc, eq } from "drizzle-orm";
import { expenseCategories, expenseGroups } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** The organisation's categories in form order. */
export function listExpenseCategories(
  db: Db,
  orgId: string,
  { activeOnly = false } = {},
) {
  return db
    .select()
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.orgId, orgId),
        activeOnly ? eq(expenseCategories.active, true) : undefined,
      ),
    )
    .orderBy(asc(expenseCategories.sortOrder));
}

/** The active groups; the same for every organisation. */
export function listExpenseGroups(db: Db) {
  return db
    .select()
    .from(expenseGroups)
    .where(eq(expenseGroups.active, true))
    .orderBy(asc(expenseGroups.sortOrder));
}

/** The categories that are on, as the pickers show them. */
export async function activeCategories(db: Db, orgId: string) {
  const rows = await listExpenseCategories(db, orgId, { activeOnly: true });
  return rows.map(({ id, name }) => ({ id, name }));
}
