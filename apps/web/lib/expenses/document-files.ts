import { createHash } from "crypto";
import { and, asc, eq, isNull, ne, or } from "drizzle-orm";
import {
  documentAttachments,
  documents,
  files,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  assertFileFree,
  attachFile,
  detachFile,
  FileInUseError,
  InvalidContentError,
  lockDocument,
  PeriodClosedError,
  PURCHASE_KINDS,
  type Kind,
} from "@/lib/books";
import { linkWaitingCredit, waitingItemOfFile } from "@/lib/documents";
import { createLogger } from "@/lib/logging";
import { putObject, StorageLimitError } from "@/lib/storage";
import { checkReceiptFile } from "./file-checks";

const log = createLogger("document-files");

/** Most files one expense can hold. */
export const MAX_DOCUMENT_FILES = 10;

/** One transaction of the organisation; storage is never called inside it. */
export type FileScope = <T>(fn: (db: Db) => Promise<T>) => Promise<T>;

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
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.contentSha256, sha),
        ne(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        or(
          isNull(inboundDocuments.documentId),
          ne(inboundDocuments.documentId, documentId),
        ),
      ),
    )
    .limit(1);
  return !!row;
}

type NewFile = typeof files.$inferInsert;

/** The one `file` row of these bytes; an earlier one keeps its key and name. */
async function fileRow(db: Db, row: NewFile): Promise<string> {
  await db
    .insert(files)
    .values(row)
    .onConflictDoNothing({ target: [files.orgId, files.sha256] });
  const [file] = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.orgId, row.orgId), eq(files.sha256, row.sha256)));
  return file.id;
}

/** Attaches the stored bytes, under the expense's lock. */
async function attachUpload(
  db: Db,
  documentId: string,
  row: NewFile,
): Promise<AddDocumentFileResult> {
  const { orgId, sha256 } = row;
  await lockDocument(db, orgId, documentId);
  const fileId = await fileRow(db, row);
  const held = await listDocumentFiles(db, orgId, documentId);
  if (held.some((f) => f.fileId === fileId)) return refused("alreadyAttached");
  if (held.length >= MAX_DOCUMENT_FILES) return refused("tooMany");
  await assertFileFree(db, { orgId, documentId, fileId });
  // A supplier credit takes its waiting credit note, and the item with it.
  if (await linkWaitingCredit(db, orgId, documentId, sha256)) {
    return { kind: "added", fileId };
  }
  if (await waitsInInbox(db, orgId, documentId, sha256)) {
    return refused("usedElsewhere");
  }
  await attachFile(db, { orgId, documentId, fileId, provenance: "manual" });
  return { kind: "added", fileId };
}

function refusalOf(err: unknown): ReturnType<typeof refused> {
  if (err instanceof FileInUseError) {
    return refused("usedElsewhere", err.documentId);
  }
  throw err;
}

/** Checks the bytes and puts them in storage; the `file` row is the caller's to write. */
async function putUpload(
  orgId: string,
  file: { bytes: Buffer; name: string },
): Promise<{ row: NewFile } | ReturnType<typeof refused>> {
  const check = checkReceiptFile(file.bytes);
  if (!check.ok) return refused(check.code);
  const sha256 = createHash("sha256").update(file.bytes).digest("hex");
  // Named by content, so the same upload twice writes the same object.
  const storageKey = `${orgId}/files/${sha256}.${check.ext}`;
  try {
    await putObject(storageKey, file.bytes);
  } catch (err) {
    if (err instanceof StorageLimitError) return refused("demoStorage");
    log.error("expense file store failed", {
      orgId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return refused("failed");
  }
  return {
    row: {
      orgId,
      storageKey,
      sha256,
      mimeType: check.mime,
      size: file.bytes.length,
      // Only the base name: the client path is not stored.
      originalName: (file.name.split(/[\\/]/).pop() || "file").slice(0, 255),
    },
  };
}

/** No document has this id: `assertFileFree` then refuses a holder of any id. */
const NO_DOCUMENT = "00000000-0000-0000-0000-000000000000";

export type StoreReceiptResult =
  { kind: "stored"; fileId: string; row: NewFile } | ReturnType<typeof refused>;

/**
 * Stores a receipt before its expense exists: the bill takes it in the
 * transaction that makes it. A file of another expense is refused at once,
 * with the id of that expense.
 */
export async function storeReceiptFile(
  scope: FileScope,
  orgId: string,
  file: { bytes: Buffer; name: string },
  /** `forCredit`: the upload of the supplier credit form. */
  { forCredit = false } = {},
): Promise<StoreReceiptResult> {
  const stored = await putUpload(orgId, file);
  if (!("row" in stored)) return stored;
  const { row } = stored;
  return scope(async (db) => {
    const fileId = await fileRow(db, row);
    await assertFileFree(db, { orgId, documentId: NO_DOCUMENT, fileId });
    // Waiting in the inbox: only the form of that item takes it, or, for a
    // credit note, the supplier credit form.
    const waiting = await waitingItemOfFile(db, orgId, row.sha256);
    if (waiting && !(waiting.creditNote && forCredit)) {
      const code = waiting.creditNote ? "creditNote" : "waitsInInbox";
      return refused(code, undefined, waiting.id);
    }
    return { kind: "stored" as const, fileId, row };
  }).catch((err) => refusalOf(err));
}

/** "Add my file to it": a stored receipt goes to an expense the user already has. */
export async function attachReceiptFile(
  scope: FileScope,
  orgId: string,
  documentId: string,
  fileId: string,
): Promise<AddDocumentFileResult> {
  return scope(async (db) => {
    if (!(await isPurchase(db, orgId, documentId))) return refused("notFound");
    const [row] = await db
      .select()
      .from(files)
      .where(and(eq(files.orgId, orgId), eq(files.id, fileId)));
    if (!row) return refused("notFound");
    return attachUpload(db, documentId, row);
  }).catch((err) => refusalOf(err));
}

/**
 * Adds a file to an expense: the type is read from the bytes, the size is
 * capped, and one receipt stays one record. A `file` row that ends up on no
 * document stays: nothing removes unused files yet.
 */
export async function addDocumentFile(
  scope: FileScope,
  orgId: string,
  documentId: string,
  file: { bytes: Buffer; name: string },
): Promise<AddDocumentFileResult> {
  if (!(await scope((db) => isPurchase(db, orgId, documentId)))) {
    return refused("notFound");
  }
  const stored = await putUpload(orgId, file);
  if (!("row" in stored)) return stored;
  const { row } = stored;
  return scope((db) =>
    attachUpload(db, documentId, row).catch((err) => refusalOf(err)),
  );
}

export type RemoveDocumentFileResult =
  "removed" | "notFound" | "sourceFileLocked" | "periodClosed";

/** Takes a file off an expense. The stored object stays: nothing removes unused files yet. */
export async function removeDocumentFile(
  scope: FileScope,
  orgId: string,
  documentId: string,
  fileId: string,
): Promise<RemoveDocumentFileResult> {
  try {
    return await scope(async (db) => {
      if (!(await isPurchase(db, orgId, documentId))) return "notFound";
      const held = await listDocumentFiles(db, orgId, documentId);
      if (!held.some((f) => f.fileId === fileId)) return "notFound";
      await detachFile(db, { orgId, documentId, fileId });
      return "removed";
    });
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
}
