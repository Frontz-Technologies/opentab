import { eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** Sample data goes in only when the organisation holds no document. */
export async function hasNoBusinessRows(
  db: Db,
  orgId: string,
): Promise<boolean> {
  const [document] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.orgId, orgId))
    .limit(1);
  return !document;
}
