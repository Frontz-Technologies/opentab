import { and, eq, isNull } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_STATUS,
  inboxItems,
  INBOX_ITEM_STATUS,
  type InboxItemDirection,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { InboxItem } from "@opentab/db/schema";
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
        // Nothing was read, so nothing can be settled.
        toBeSettled: false,
        fetchedAt: new Date(),
      })
      .onConflictDoNothing(),
  );
}

/**
 * Whether a row still waits with nothing of its document read. A good read of
 * it is stored over it; an ignored one stays.
 */
export function isDamagedRow(
  row: Pick<InboxItem, "reviewReason" | "status" | "documentId">,
): boolean {
  return (
    row.reviewReason === SOURCE_REVIEW_REASON.INVALID_SOURCE &&
    row.status === INBOX_ITEM_STATUS.UNMATCHED &&
    !row.documentId
  );
}

/** `isDamagedRow` as a condition of a write. */
export const damagedRows = () =>
  and(
    eq(inboxItems.reviewReason, SOURCE_REVIEW_REASON.INVALID_SOURCE),
    eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
    isNull(inboxItems.documentId),
  );

/** Removes the open cards of a damaged row that is being written over. */
export async function dropOpenFlags(
  tx: Db,
  orgId: string,
  inboxItemId: string,
): Promise<void> {
  await tx
    .delete(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItemId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
}
