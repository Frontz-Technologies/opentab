import { and, eq } from "drizzle-orm";
import { inboundDocuments, INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";
import { db } from "@/lib/db";

/** Stores a row as IGNORED with a reason, only while it is still UNMATCHED. */
export async function ignoreStillUnmatched(
  orgId: string,
  rowId: string,
  reason: string,
): Promise<void> {
  await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: reason,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, rowId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      ),
    );
}
