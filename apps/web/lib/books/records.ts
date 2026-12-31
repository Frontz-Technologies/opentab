import { and, eq, exists, or } from "drizzle-orm";
import { documents, expenses, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** True when the organisation has a document (deleted and void ones too: they keep their amounts) or an expense. */
export async function orgHasRecords(db: Db, orgId: string): Promise<boolean> {
  const rows = await db
    .select({ id: organisations.id })
    .from(organisations)
    .where(
      and(
        eq(organisations.id, orgId),
        or(
          exists(
            db
              .select({ id: documents.id })
              .from(documents)
              .where(eq(documents.orgId, orgId)),
          ),
          exists(
            db
              .select({ id: expenses.id })
              .from(expenses)
              .where(eq(expenses.orgId, orgId)),
          ),
        ),
      ),
    );
  return rows.length > 0;
}
