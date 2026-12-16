import { and, asc, eq } from "drizzle-orm";
import { expenseCategories } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { ensureCategoriesSeeded } from "@/lib/expenses";

/**
 * Active categories of the org, for the "missing category" picker. A new
 * organisation has no categories until one is first needed, so seed them.
 */
export async function activeCategories(
  orgId: string,
  countryCode: string | null,
) {
  await ensureCategoriesSeeded(orgId, countryCode);
  return db
    .select({ id: expenseCategories.id, name: expenseCategories.name })
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.orgId, orgId),
        eq(expenseCategories.active, true),
      ),
    )
    .orderBy(asc(expenseCategories.sortOrder));
}
