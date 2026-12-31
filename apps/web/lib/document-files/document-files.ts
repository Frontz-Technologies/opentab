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
  FileGoneError,
  FileInUseError,
  InvalidContentError,
  lockDocument,
  PeriodClosedError,
  PURCHASE_KINDS,
  type Kind,
} from "@/lib/books";
import { checkReceiptFile } from "@/lib/expenses";
import {
  claimFile,
  confirmFile,
  factsOf,
  putClaimedFile,
  uploadFile,
  type FileFacts,
  type FileScope,
  type NewUpload,
} from "@/lib/files";
import { linkWaitingCredit, waitingItemOfFile } from "@/lib/inbox";
import { createLogger } from "@/lib/logging";
import { StorageLimitError } from "@/lib/storage";

const log = createLogger("document-files");

/** Most files one expense can hold. */
export const MAX_DOCUMENT_FILES = 10;

type RefusalCode =
  | "notFound"
  | "empty"
  | "tooLarge"
  | "type"
  | "tooMany"
  | "alreadyAttached"
  | "usedElsewhere"
  | "waitsInInbox"
  /** The file waits in the inbox as a credit note: the credit form takes it. */
  | "creditNote"
  | "demoStorage"
  /** The file has no stored bytes: it has to be uploaded again. */
  | "fileGone"
  | "failed";

export type AddDocumentFileResult =
  | { kind: "added"; fileId: string }
  | {
      kind: "refused";
      code: RefusalCode;
      /** With `usedElsewhere`: the other expense that holds the file. */
      documentId?: string;
      /** With `waitsInInbox`: the item whose form takes the file. */
      inboxId?: string;
    };

const refused = (code: RefusalCode, documentId?: string, inboxId?: string) => ({
  kind: "refused" as const,
  code,
  ...(documentId && { documentId }),
  ...(inboxId && { inboxId }),
});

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

function refusalOf(err: unknown): ReturnType<typeof refused> {
  if (err instanceof FileInUseError) {
    return refused("usedElsewhere", err.documentId);
  }
  if (err instanceof FileGoneError) return refused("fileGone");
  throw err;
}

/** A failed upload as a refusal: the screens show a code, the log keeps the cause. */
function uploadRefusal(orgId: string, err: unknown) {
  if (err instanceof StorageLimitError) return refused("demoStorage");
  if (err instanceof FileGoneError) return refused("fileGone");
  log.error("expense file store failed", {
    orgId,
    errorMessage: err instanceof Error ? err.message : String(err),
  });
  return refused("failed");
}

/** The bytes as an upload, or why they are no receipt. */
function checkedUpload(file: {
  bytes: Buffer;
  name: string;
}): { upload: NewUpload } | ReturnType<typeof refused> {
  const check = checkReceiptFile(file.bytes);
  if (!check.ok) return refused(check.code);
  const { bytes, name } = file;
  return { upload: { bytes, name, mime: check.mime, ext: check.ext } };
}

type ClaimReceiptResult =
  | { kind: "claimed"; fileId: string; storageKey: string }
  | ReturnType<typeof refused>;

/**
 * The `file` row of a receipt whose expense does not exist yet, with every
 * refusal given before a byte moves. A file of another expense is refused with
 * the id of that expense.
 */
async function claimReceipt(
  db: Db,
  orgId: string,
  facts: FileFacts,
  /** `forCredit`: the upload of the supplier credit form. */
  { forCredit = false } = {},
): Promise<ClaimReceiptResult> {
  const file = await claimFile(db, orgId, facts);
  try {
    await assertNoHolder(db, orgId, file.id);
  } catch (err) {
    return refusalOf(err);
  }
  // Waiting in the inbox: only the form of that item takes it, or, for a
  // credit note, the supplier credit form.
  const waiting = await waitingItemOfFile(db, orgId, facts.sha256);
  if (waiting && !(waiting.creditNote && forCredit)) {
    const code = waiting.creditNote ? "creditNote" : "waitsInInbox";
    return refused(code, undefined, waiting.id);
  }
  return { kind: "claimed", fileId: file.id, storageKey: file.storageKey };
}

export type StoreReceiptResult =
  | { kind: "stored"; fileId: string; mimeType: string }
  | ReturnType<typeof refused>;

/**
 * Stores a receipt before its expense exists: the bill takes it in the
 * transaction that makes it.
 */
export async function storeReceiptFile(
  scope: FileScope,
  orgId: string,
  file: { bytes: Buffer; name: string },
  options: { forCredit?: boolean } = {},
): Promise<StoreReceiptResult> {
  const checked = checkedUpload(file);
  if (!("upload" in checked)) return checked;
  const { upload } = checked;
  try {
    const claimed = await scope((db) =>
      claimReceipt(db, orgId, factsOf(upload), options),
    );
    if (claimed.kind !== "claimed") return claimed;
    const { fileId, storageKey } = claimed;
    await putClaimedFile(storageKey, upload.bytes);
    await scope((db) => confirmFile(db, orgId, { fileId, storageKey }));
    return { kind: "stored", fileId, mimeType: upload.mime };
  } catch (err) {
    return uploadRefusal(orgId, err);
  }
}

/**
 * Puts a stored file on an expense, under the expense's lock: the type was read
 * at the upload, and one receipt stays one record. Every refusal is given
 * before the first write.
 */
export async function attachReceiptFile(
  db: Db,
  orgId: string,
  documentId: string,
  fileId: string,
): Promise<AddDocumentFileResult> {
  if (!(await isPurchase(db, orgId, documentId))) return refused("notFound");
  await lockDocument(db, orgId, documentId);
  const [file] = await db
    .select({ sha256: files.sha256 })
    .from(files)
    .where(and(eq(files.orgId, orgId), eq(files.id, fileId)));
  if (!file) return refused("notFound");
  const held = await listDocumentFiles(db, orgId, documentId);
  if (held.some((f) => f.fileId === fileId)) return refused("alreadyAttached");
  if (held.length >= MAX_DOCUMENT_FILES) return refused("tooMany");
  try {
    await assertFileFree(db, { orgId, documentId, fileId });
    // A supplier credit takes its waiting credit note, and the item with it.
    if (await linkWaitingCredit(db, orgId, documentId, file.sha256)) {
      return { kind: "added", fileId };
    }
    if (await waitsInInbox(db, orgId, documentId, file.sha256)) {
      return refused("usedElsewhere");
    }
    await attachFile(db, { orgId, documentId, fileId, provenance: "manual" });
  } catch (err) {
    return refusalOf(err);
  }
  return { kind: "added", fileId };
}

/** Uploads a file and puts it on an expense. */
export async function addDocumentFile(
  scope: FileScope,
  orgId: string,
  documentId: string,
  file: { bytes: Buffer; name: string },
): Promise<AddDocumentFileResult> {
  if (!(await scope((db) => isPurchase(db, orgId, documentId)))) {
    return refused("notFound");
  }
  const checked = checkedUpload(file);
  if (!("upload" in checked)) return checked;
  let fileId: string;
  try {
    fileId = (await uploadFile(scope, orgId, checked.upload)).id;
  } catch (err) {
    return uploadRefusal(orgId, err);
  }
  return scope((db) => attachReceiptFile(db, orgId, documentId, fileId));
}

export type RemoveDocumentFileResult =
  "removed" | "notFound" | "sourceFileLocked" | "periodClosed";

/**
 * Takes a file off an expense. The daily sweep removes it when nothing else
 * uses it.
 */
export async function removeDocumentFile(
  db: Db,
  orgId: string,
  documentId: string,
  fileId: string,
): Promise<RemoveDocumentFileResult> {
  if (!(await isPurchase(db, orgId, documentId))) return "notFound";
  const held = await listDocumentFiles(db, orgId, documentId);
  if (!held.some((f) => f.fileId === fileId)) return "notFound";
  try {
    await detachFile(db, { orgId, documentId, fileId });
  } catch (err) {
    if (err instanceof PeriodClosedError) return "periodClosed";
    if (
      err instanceof InvalidContentError &&
      err.code === "source_file_locked"
    ) {
      return "sourceFileLocked";
    }
    throw err;
  }
  return "removed";
}
