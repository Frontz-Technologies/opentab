import { eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** True when the organisation has a document, deleted and void ones too: they keep their amounts. */
export async function orgHasRecords(db: Db, orgId: string): Promise<boolean> {
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.orgId, orgId))
    .limit(1);
  return rows.length > 0;
}
