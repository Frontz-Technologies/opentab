import { createHash } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  documentAttachments,
  inboundDocuments,
  INBOUND_DOCUMENT_PDF_STATE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { attachFile } from "@/lib/books";
import { db } from "@/lib/db";
import { storeSourceFile } from "@/lib/expenses";
import { isUuid } from "./ids";
import { lockRecordAndTarget, storedFileId, type Tx } from "./link";

export type AttachResult =
  "attached" | "skipped_user_file" | "already_has_file" | "gone";

const LINKED = [
  INBOUND_DOCUMENT_STATUS.MATCHED,
  INBOUND_DOCUMENT_STATUS.CONFIRMED,
];

interface FileFacts {
  filePath: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  fileHash: string;
}

/**
 * Adds the `original` attachment to the document the row is linked to, unless
 * it already has any file. The caller holds the document's lock.
 */
async function attachToTarget(
  tx: Tx,
  orgId: string,
  documentId: string,
  file: FileFacts,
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
  const fileId = await storedFileId(tx, orgId, {
    filePath: file.filePath,
    fileName: file.fileName,
    mimeType: file.mimeType,
    fileSize: file.fileSize,
    contentSha256: file.fileHash,
  });
  await attachFile(tx, { orgId, documentId, fileId, provenance: "original" });
  return "attached";
}

/**
 * Stores bytes as the linked source row's original file and attaches it. Row
 * lock: two runs attach one file; a file the user added meanwhile wins. Returns
 * "gone" if the row was deleted, ignored or unlinked; blob stays. markFetched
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
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const filePath = await storeSourceFile(orgId, sha256, buffer, fileName);
  const file: FileFacts = {
    filePath,
    fileName,
    mimeType,
    fileSize: buffer.length,
    fileHash: sha256,
  };

  return db.transaction(async (tx) => {
    // Read without a lock to learn the document; the lock order is the document
    // first, then the record, and the link is checked again under both.
    const [peek] = await tx
      .select({ documentId: inboundDocuments.documentId })
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, docId),
          eq(inboundDocuments.orgId, orgId),
          inArray(inboundDocuments.status, LINKED),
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
      !(LINKED as number[]).includes(locked.row.status) ||
      locked.row.documentId !== documentId
    ) {
      return "gone";
    }
    if (locked.row.filePath) return "already_has_file";

    const result = await attachToTarget(tx, orgId, documentId, file);
    if (result !== "attached") return result;
    await tx
      .update(inboundDocuments)
      .set({
        contentSha256: sha256,
        filePath,
        fileName,
        mimeType,
        fileSize: buffer.length,
        fetchedAt: new Date(),
        updatedAt: new Date(),
        ...(markFetched
          ? {
              pdfState: INBOUND_DOCUMENT_PDF_STATE.FETCHED,
              pdfReason: null,
              pdfNextAttemptAt: null,
            }
          : {}),
      })
      .where(
        and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
      );
    return "attached";
  });
}

/** True when the document a source row is linked to already holds any file. */
export async function linkedTargetHasFile(
  orgId: string,
  docId: string,
): Promise<boolean> {
  if (!isUuid(docId)) return false;
  const [doc] = await db
    .select({ documentId: inboundDocuments.documentId })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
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
}
