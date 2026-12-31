import { and, eq } from "drizzle-orm";
import { expenseCategories } from "@opentab/db/schema";
import { db as defaultDb } from "@/lib/db";
import type { Db } from "@opentab/db";

/**
 * Verifies cross-table FK ids belong to the session's org before a write.
 * Throws Error("cross-org-access"); callers propagate it or catch it. One helper
 * per table: generic drizzle Table constraints are awkward.
 */

const CROSS_ORG = "cross-org-access";

export async function assertExpenseCategoryInOrg(
  db: Db,
  id: string,
  orgId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: expenseCategories.id })
    .from(expenseCategories)
    .where(
      and(eq(expenseCategories.id, id), eq(expenseCategories.orgId, orgId)),
    )
    .limit(1);
  if (!row) throw new Error(CROSS_ORG);
}
