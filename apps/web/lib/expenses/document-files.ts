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
  | "demoStorage"
  | "failed";

export type AddDocumentFileResult =
  | { kind: "added"; fileId: string }
  | {
      kind: "refused";
      code: RefusalCode;
      /** With `usedElsewhere`: the other expense that holds the file. */
      documentId?: string;
    };

const refused = (code: RefusalCode, documentId?: string) => ({
  kind: "refused" as const,
  code,
  ...(documentId && { documentId }),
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
  if (await waitsInInbox(db, orgId, documentId, sha256)) {
    return refused("usedElsewhere");
  }
  await attachFile(db, { orgId, documentId, fileId, provenance: "manual" });
  return { kind: "added", fileId };
}

function refusalOf(err: unknown): AddDocumentFileResult {
  if (err instanceof FileInUseError) {
    return refused("usedElsewhere", err.documentId);
  }
  throw err;
}

/**
 * Adds a file to an expense: the type is read from the bytes, the size is
 * capped, and one receipt stays one record. A `file` row that ends up on no
 * document is left to the cleanup of unused files.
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
  const row: NewFile = {
    orgId,
    storageKey,
    sha256,
    mimeType: check.mime,
    size: file.bytes.length,
    // Only the base name: the client path is not stored.
    originalName: (file.name.split(/[\\/]/).pop() || "file").slice(0, 255),
  };
  return scope((db) =>
    attachUpload(db, documentId, row).catch((err) => refusalOf(err)),
  );
}

export type RemoveDocumentFileResult =
  "removed" | "notFound" | "sourceFileLocked" | "periodClosed";

/** Takes a file off an expense. The stored object stays for the cleanup of unused files. */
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
