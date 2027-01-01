import { and, eq } from "drizzle-orm";
import {
  documentAttachments,
  inboxItems,
  INBOX_ITEM_PDF_STATE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { attachFile } from "@/lib/books";
import { inOrg } from "@/lib/tenancy";
import type { Db } from "@opentab/db";
import { isUuid } from "./ids";
import { lockRecordAndTarget } from "./link";
import { takeOrgTurn } from "./lock";

export type AttachResult =
  "attached" | "skipped_user_file" | "already_has_file" | "gone";

/**
 * Adds the `original` attachment to the document the row is linked to, unless
 * it already has any file. The caller holds the document's lock.
 */
async function attachToTarget(
  tx: Db,
  orgId: string,
  documentId: string,
  fileId: string,
): Promise<"attached" | "skipped_user_file"> {
  const [any] = await tx
    .select({ id: documentAttachments.id })
    .from(documentAttachments)
    .where(
      and(
        eq(documentAttachments.orgId, orgId),
        eq(documentAttachments.documentId, documentId),
      ),
    )
    .limit(1);
  if (any) return "skipped_user_file";
  await attachFile(tx, { orgId, documentId, fileId, provenance: "original" });
  return "attached";
}

export type AttachSourceResult =
  | { kind: "attached"; documentId: string }
  | { kind: "not_found" }
  | { kind: Exclude<AttachResult, "attached"> };

/**
 * Puts a stored file on the linked source row's document as its original, and
 * marks the row's PDF fetched with it. Row lock: two runs attach one file; a
 * file the user added meanwhile wins. "gone": the row was ignored or unlinked.
 */
export async function attachSourceFile(
  tx: Db,
  orgId: string,
  itemId: string,
  fileId: string,
): Promise<AttachSourceResult> {
  // A merge of two bills moves the record to the one that stays: in the
  // organisation's turn it cannot do so between the read and the lock below.
  await takeOrgTurn(tx, orgId);
  // Read without a lock to learn the document; the lock order is the document
  // first, then the record, and the link is checked again under both.
  const [peek] = await tx
    .select({
      status: inboxItems.status,
      documentId: inboxItems.documentId,
    })
    .from(inboxItems)
    .where(and(eq(inboxItems.id, itemId), eq(inboxItems.orgId, orgId)));
  if (!peek) return { kind: "not_found" };
  const { documentId } = peek;
  if (peek.status !== INBOX_ITEM_STATUS.MATCHED || !documentId) {
    return { kind: "gone" };
  }
  const locked = await lockRecordAndTarget(tx, orgId, {
    rowId: itemId,
    documentId,
  });
  if (
    !locked ||
    locked.row.status !== INBOX_ITEM_STATUS.MATCHED ||
    locked.row.documentId !== documentId
  ) {
    return { kind: "gone" };
  }
  if (locked.row.fileId) return { kind: "already_has_file" };

  const result = await attachToTarget(tx, orgId, documentId, fileId);
  if (result !== "attached") return { kind: result };
  await tx
    .update(inboxItems)
    .set({
      fileId,
      fetchedAt: new Date(),
      updatedAt: new Date(),
      pdfState: INBOX_ITEM_PDF_STATE.FETCHED,
      pdfReason: null,
      pdfNextAttemptAt: null,
    })
    .where(and(eq(inboxItems.id, itemId), eq(inboxItems.orgId, orgId)));
  return { kind: "attached", documentId };
}

/** True when the document a source row is linked to already holds any file. */
export async function linkedTargetHasFile(
  orgId: string,
  docId: string,
): Promise<boolean> {
  if (!isUuid(docId)) return false;
  return inOrg({ orgId }, async (db) => {
    const [doc] = await db
      .select({ documentId: inboxItems.documentId })
      .from(inboxItems)
      .where(and(eq(inboxItems.id, docId), eq(inboxItems.orgId, orgId)));
    if (!doc?.documentId) return false;
    const [row] = await db
      .select({ id: documentAttachments.id })
      .from(documentAttachments)
      .where(
        and(
          eq(documentAttachments.orgId, orgId),
          eq(documentAttachments.documentId, doc.documentId),
        ),
      )
      .limit(1);
    return Boolean(row);
  });
}
