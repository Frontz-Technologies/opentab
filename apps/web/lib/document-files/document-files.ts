import { and, asc, eq, isNull, ne, or } from "drizzle-orm";
import {
  documentAttachments,
  documents,
  files,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  assertFileFree,
  assertNoHolder,
  attachFile,
  detachFile,
  FileInUseError,
  lockDocument,
  PURCHASE_KINDS,
  type Kind,
} from "@/lib/books";
import { claimFile, type FileFacts } from "@/lib/files";
import { linkWaitingCredit, waitingItemOfFile } from "@/lib/inbox";

/** Most files one expense can hold. */
export const MAX_DOCUMENT_FILES = 10;

/** Why a file cannot go to an expense: a reason word the screens translate. */
export type ReceiptRefusal = {
  reason:
    | "not_found"
    | "too_many_files"
    | "already_attached"
    | "file_in_use"
    | "waits_in_inbox"
    /** The file waits in the inbox as a credit note: the credit form takes it. */
    | "waits_as_credit_note";
  /** With `file_in_use`: the other expense that holds the file. */
  documentId?: string;
  /** With a waiting file: the item whose form takes it. */
  inboxId?: string;
};

/** A bill or supplier credit of the organisation that is not deleted. */
async function isPurchase(db: Db, orgId: string, documentId: string) {
  const [doc] = await db
    .select({ kind: documents.kind })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, documentId),
        isNull(documents.deletedAt),
      ),
    );
  return !!doc && PURCHASE_KINDS.includes(doc.kind as Kind);
}

/** The files of an expense, oldest first. */
export async function listDocumentFiles(
  db: Db,
  orgId: string,
  documentId: string,
) {
  return db
    .select({
      fileId: files.id,
      name: files.originalName,
      size: files.size,
      storageKey: files.storageKey,
      provenance: documentAttachments.provenance,
    })
    .from(documentAttachments)
    .innerJoin(
      files,
      and(
        eq(files.orgId, documentAttachments.orgId),
        eq(files.id, documentAttachments.fileId),
      ),
    )
    .where(
      and(
        eq(documentAttachments.orgId, orgId),
        eq(documentAttachments.documentId, documentId),
      ),
    )
    .orderBy(asc(documentAttachments.createdAt), asc(files.id));
}

/** True when these bytes wait in the inbox, or belong to another record there. */
async function waitsInInbox(
  db: Db,
  orgId: string,
  documentId: string,
  sha: string,
) {
  const [row] = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .innerJoin(
      files,
      and(eq(files.orgId, inboxItems.orgId), eq(files.id, inboxItems.fileId)),
    )
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(files.sha256, sha),
        ne(inboxItems.status, INBOX_ITEM_STATUS.IGNORED),
        or(
          isNull(inboxItems.documentId),
          ne(inboxItems.documentId, documentId),
        ),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * The `file` row of a receipt whose expense does not exist yet, with every
 * refusal given before a byte moves. A file of another expense is refused with
 * the id of that expense.
 */
export async function claimReceipt(
  db: Db,
  orgId: string,
  facts: FileFacts,
  /** `forCredit`: the upload of the supplier credit form. */
  { forCredit = false } = {},
): Promise<{ fileId: string; storageKey: string } | ReceiptRefusal> {
  const file = await claimFile(db, orgId, facts);
  try {
    await assertNoHolder(db, orgId, file.id);
  } catch (err) {
    if (!(err instanceof FileInUseError)) throw err;
    return { reason: "file_in_use", documentId: err.documentId };
  }
  // Waiting in the inbox: only the form of that item takes it, or, for a
  // credit note, the supplier credit form.
  const waiting = await waitingItemOfFile(db, orgId, facts.sha256);
  if (waiting && !(waiting.creditNote && forCredit)) {
    const reason = waiting.creditNote
      ? "waits_as_credit_note"
      : "waits_in_inbox";
    return { reason, inboxId: waiting.id };
  }
  return { fileId: file.id, storageKey: file.storageKey };
}

/**
 * Puts a stored file on an expense, under the expense's lock: the type was read
 * at the upload, and one receipt stays one record. Every refusal is given
 * before the first write; a file another expense holds, or one without bytes,
 * throws the error of the books.
 */
export async function attachReceiptFile(
  db: Db,
  orgId: string,
  documentId: string,
  fileId: string,
): Promise<ReceiptRefusal | undefined> {
  if (!(await isPurchase(db, orgId, documentId))) {
    return { reason: "not_found" };
  }
  await lockDocument(db, orgId, documentId);
  const [file] = await db
    .select({ sha256: files.sha256 })
    .from(files)
    .where(and(eq(files.orgId, orgId), eq(files.id, fileId)));
  if (!file) return { reason: "not_found" };
  const held = await listDocumentFiles(db, orgId, documentId);
  if (held.some((f) => f.fileId === fileId)) {
    return { reason: "already_attached" };
  }
  if (held.length >= MAX_DOCUMENT_FILES) return { reason: "too_many_files" };
  await assertFileFree(db, { orgId, documentId, fileId });
  // A supplier credit takes its waiting credit note, and the item with it.
  if (await linkWaitingCredit(db, orgId, documentId, file.sha256)) return;
  if (await waitsInInbox(db, orgId, documentId, file.sha256)) {
    return { reason: "file_in_use" };
  }
  await attachFile(db, { orgId, documentId, fileId, provenance: "manual" });
}

/**
 * Takes a file off an expense; false when the expense or its file is not there.
 * The books refuse the received original and a closed period.
 */
export async function removeDocumentFile(
  db: Db,
  orgId: string,
  documentId: string,
  fileId: string,
): Promise<boolean> {
  if (!(await isPurchase(db, orgId, documentId))) return false;
  const held = await listDocumentFiles(db, orgId, documentId);
  if (!held.some((f) => f.fileId === fileId)) return false;
  await detachFile(db, { orgId, documentId, fileId });
  return true;
}
