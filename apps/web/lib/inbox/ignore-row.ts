import { and, eq, ne } from "drizzle-orm";
import { inboundDocuments, INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** Stores a row as IGNORED with a reason, only while it is still UNMATCHED. */
export async function ignoreStillUnmatched(
  db: Db,
  orgId: string,
  rowId: string,
  reason: string,
): Promise<void> {
  await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      buildFailure: null,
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

/** The reason a record is ignored because another record of its UID is. */
export const SAME_UID_AS_IGNORED = "same_uid_as_ignored";

/**
 * Whether another record of this UID was ignored by a person or flag action,
 * so the arriving one is ignored too. A tax-office cancellation does not count;
 * its replacement is new.
 */
export async function hasIgnoredSibling(
  db: Db,
  orgId: string,
  row: { id: string; sourceUid: string | null },
): Promise<boolean> {
  if (!row.sourceUid) return false;
  const found = await db
    .select({ reason: inboundDocuments.ignoreReason })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.sourceUid, row.sourceUid),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        ne(inboundDocuments.id, row.id),
      ),
    );
  // The provider's IGNORE_REASON.CANCELLED_IN_SOURCE; documents may not import the provider.
  return found.some((r) => r.reason !== "cancelled_in_source");
}
