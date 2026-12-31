import { and, eq, isNull } from "drizzle-orm";
import {
  inboxItems,
  INBOX_ITEM_STATUS,
  type InboxItemDirection,
} from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import { SOURCE_REVIEW_REASON, type SourceRecord } from "./types";

/**
 * Keeps a record the source sent in a form that cannot be read, so a person
 * sees it. It holds the source's name for the record and nothing of its
 * content. A record that already has a row is left as it is.
 */
export async function storeDamagedRecord(
  orgId: string,
  record: {
    source: SourceRecord["source"];
    externalRef: string;
    direction: InboxItemDirection;
    issueDate?: string | null;
  },
): Promise<void> {
  await inOrg({ orgId }, (db) =>
    db
      .insert(inboxItems)
      .values({
        ...record,
        orgId,
        kind: record.direction === "purchase" ? "bill" : "invoice",
        reviewReason: SOURCE_REVIEW_REASON.INVALID_SOURCE,
      })
      .onConflictDoNothing(),
  );
}

/**
 * Removes a damaged record that still waits, so that a good read of it is
 * stored as new. An ignored one stays. Call it in the organisation's turn.
 */
export async function dropDamagedRecord(
  orgId: string,
  inboxItemId: string,
): Promise<void> {
  await inOrg({ orgId }, (db) =>
    db
      .delete(inboxItems)
      .where(
        and(
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.id, inboxItemId),
          eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
          isNull(inboxItems.documentId),
          eq(inboxItems.reviewReason, SOURCE_REVIEW_REASON.INVALID_SOURCE),
        ),
      ),
  );
}
