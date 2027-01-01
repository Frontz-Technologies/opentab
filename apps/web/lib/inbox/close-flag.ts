import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_STATUS,
  type DocumentFlagStatus,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/**
 * Closes a flag only while it is still open in this org, so settling twice or
 * settling a dismissed flag changes nothing. Returns whether it closed.
 */
export async function closeFlag(
  db: Db,
  orgId: string,
  flagId: string,
  status: DocumentFlagStatus,
): Promise<boolean> {
  const closed = await db
    .update(documentFlags)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(documentFlags.id, flagId),
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    )
    .returning({ id: documentFlags.id });
  return closed.length > 0;
}
