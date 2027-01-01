import { and, eq } from "drizzle-orm";
import {
  documentAttachments,
  inboxItems,
  INBOX_ITEM_PDF_STATE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { attachFile } from "@/lib/books";
import { safeExtension } from "@/lib/storage";
import { inOrg } from "@/lib/tenancy";
import { uploadFile } from "@/lib/files";
import { isUuid } from "./ids";
import { lockRecordAndTarget, type Tx } from "./link";
import { takeOrgTurn } from "./lock";

export type AttachResult =
  "attached" | "skipped_user_file" | "already_has_file" | "gone";

/**
 * Adds the `original` attachment to the document the row is linked to, unless
 * it already has any file. The caller holds the document's lock.
 */
async function attachToTarget(
  tx: Tx,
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

/**
 * Stores bytes as the linked source row's original file and attaches it. Row
 * lock: two runs attach one file; a file the user added meanwhile wins. Returns
 * "gone" if the row was deleted, ignored or unlinked; the file row stays. markFetched
 * sets PDF state to fetched in the same transaction, so a crash cannot leave a
 * stored file still marked pending.
 */
export async function storeAndAttachFile(
  orgId: string,
  docId: string,
  buffer: Buffer,
  fileName: string,
  mimeType: string,
  markFetched = false,
): Promise<AttachResult> {
  if (!isUuid(docId)) return "gone";
  const { id: fileId } = await uploadFile((fn) => inOrg({ orgId }, fn), orgId, {
    bytes: buffer,
    name: fileName,
    mime: mimeType,
    ext: safeExtension(fileName),
  });

  return inOrg({ orgId }, async (tx) => {
    // A merge of two bills moves the record to the one that stays: in the
    // organisation's turn it cannot do so between the read and the lock below.
    await takeOrgTurn(tx, orgId);
    // Read without a lock to learn the document; the lock order is the document
    // first, then the record, and the link is checked again under both.
    const [peek] = await tx
      .select({ documentId: inboxItems.documentId })
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.id, docId),
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.status, INBOX_ITEM_STATUS.MATCHED),
        ),
      );
    const documentId = peek?.documentId;
    if (!documentId) return "gone";
    const locked = await lockRecordAndTarget(tx, orgId, {
      rowId: docId,
      documentId,
    });
    if (
      !locked ||
      locked.row.status !== INBOX_ITEM_STATUS.MATCHED ||
      locked.row.documentId !== documentId
    ) {
      return "gone";
    }
    if (locked.row.fileId) return "already_has_file";

    const result = await attachToTarget(tx, orgId, documentId, fileId);
    if (result !== "attached") return result;
    await tx
      .update(inboxItems)
      .set({
        fileId,
        fetchedAt: new Date(),
        updatedAt: new Date(),
        ...(markFetched
          ? {
              pdfState: INBOX_ITEM_PDF_STATE.FETCHED,
              pdfReason: null,
              pdfNextAttemptAt: null,
            }
          : {}),
      })
      .where(and(eq(inboxItems.id, docId), eq(inboxItems.orgId, orgId)));
    return "attached";
  });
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
