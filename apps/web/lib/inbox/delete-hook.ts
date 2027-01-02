import { and, eq, or } from "drizzle-orm";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { settleConflicts } from "./cancel-source";
import { isUuid } from "./ids";
import type { Tx } from "./link";

const USER_DELETED_REASON = "user_deleted";

/**
 * Call when a person voids a purchase: later ingests then return `ignored`
 * instead of drafting again. An open flag alone stays UNMATCHED.
 */
export async function markSourceRecordsDeleted(
  tx: Tx,
  orgId: string,
  documentId: string,
): Promise<void> {
  if (!isUuid(documentId)) return;

  await tx
    .update(inboxItems)
    .set({
      status: INBOX_ITEM_STATUS.IGNORED,
      buildFailure: null,
      ignoreReason: USER_DELETED_REASON,
      updatedAt: new Date(),
    })
    .where(
      and(eq(inboxItems.orgId, orgId), eq(inboxItems.documentId, documentId)),
    );
}

/**
 * Call before a save removes the document it made: records go back to
 * UNMATCHED. No person deleted anything, so nothing is ignored.
 */
export async function releaseSourceRecords(
  tx: Tx,
  orgId: string,
  documentId: string,
): Promise<void> {
  await tx
    .update(inboxItems)
    .set({
      status: INBOX_ITEM_STATUS.UNMATCHED,
      documentId: null,
      linkMethod: null,
      toBeSettled: true,
      updatedAt: new Date(),
    })
    .where(
      and(eq(inboxItems.orgId, orgId), eq(inboxItems.documentId, documentId)),
    );
}

/** A voided bill has nothing left to ask: its open cards are closed. */
async function dismissCardsOf(tx: Tx, orgId: string, documentId: string) {
  await tx
    .update(documentFlags)
    .set({ status: DOCUMENT_FLAG_STATUS.DISMISSED })
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        or(
          eq(documentFlags.documentId, documentId),
          eq(documentFlags.relatedDocumentId, documentId),
        ),
      ),
    );
}

/**
 * A voided bill was refused, so its record is ignored. A deleted sale draft
 * leaves the sale, which took place: the next sync books its record. A voided
 * external sale frees its number for a record held against it.
 */
export async function updateRecordsAfterAct(
  tx: Tx,
  orgId: string,
  act: { documentId: string; action: string; purchase: boolean },
): Promise<void> {
  const { documentId } = act;
  if (act.purchase && act.action === "void") {
    await markSourceRecordsDeleted(tx, orgId, documentId);
    await dismissCardsOf(tx, orgId, documentId);
  } else if (!act.purchase && act.action === "void") {
    await settleConflicts(tx, orgId, documentId);
  } else if (!act.purchase && act.action === "delete") {
    await releaseSourceRecords(tx, orgId, documentId);
  }
}
