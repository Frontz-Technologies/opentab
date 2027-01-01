import { and, asc, eq } from "drizzle-orm";
import { expenseCategories } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** The categories that are on, in the order the pickers show them. */
export const activeCategories = (db: Db, orgId: string) =>
  db
    .select({ id: expenseCategories.id, name: expenseCategories.name })
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.orgId, orgId),
        eq(expenseCategories.active, true),
      ),
    )
    .orderBy(asc(expenseCategories.sortOrder));
