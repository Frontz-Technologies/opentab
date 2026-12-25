import { createHash } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  documentAttachments,
  documents,
  expenseAttachments,
  expenses,
  inboundDocuments,
  invoiceAttachments,
  invoices,
  INBOUND_DOCUMENT_PDF_STATE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { attachFile, type Kind } from "@/lib/books";
import { db } from "@/lib/db";
import { storeSourceFile } from "@/lib/expenses";
import {
  assertDocumentInOrg,
  assertFileInOrg,
} from "@/lib/security/assert-same-org";
import { isUuid } from "./ids";
import { lockRecordAndTarget, storedFileId, type Tx } from "./link";
import { DOCUMENT_READ_KINDS } from "./read-kinds";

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
 * Attaches a stored file to a document of the org as its `original` file. Both
 * sides are checked against the org first, so a foreign document or file id
 * writes nothing.
 */
export async function attachFileToDocument(
  tx: Tx,
  orgId: string,
  args: { documentId: string; fileId: string },
): Promise<void> {
  await assertDocumentInOrg(tx, args.documentId, orgId);
  await assertFileInOrg(tx, args.fileId, orgId);
  await attachFile(tx, { orgId, ...args, provenance: "original" });
}

/**
 * Adds the `original` attachment to the expense, invoice or document the row
 * is linked to, unless the target already has any file. The caller holds the
 * target's lock.
 */
async function attachToTarget(
  tx: Tx,
  orgId: string,
  doc: {
    id: string;
    expenseId: string | null;
    invoiceId: string | null;
    documentId: string | null;
  },
  file: FileFacts,
): Promise<"attached" | "skipped_user_file" | "gone"> {
  if (doc.documentId) {
    const [any] = await tx
      .select({ id: documentAttachments.id })
      .from(documentAttachments)
      .where(
        and(
          eq(documentAttachments.orgId, orgId),
          eq(documentAttachments.documentId, doc.documentId),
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
    await attachFileToDocument(tx, orgId, {
      documentId: doc.documentId,
      fileId,
    });
    return "attached";
  }
  if (doc.expenseId) {
    const [any] = await tx
      .select({ id: expenseAttachments.id })
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, doc.expenseId))
      .limit(1);
    if (any) return "skipped_user_file";
    await tx.insert(expenseAttachments).values({
      expenseId: doc.expenseId,
      ...file,
      aiStatus: "completed",
      inboundDocumentId: doc.id,
      provenance: "original",
    });
    return "attached";
  }
  if (doc.invoiceId) {
    const [any] = await tx
      .select({ id: invoiceAttachments.id })
      .from(invoiceAttachments)
      .where(eq(invoiceAttachments.invoiceId, doc.invoiceId))
      .limit(1);
    if (any) return "skipped_user_file";
    await tx.insert(invoiceAttachments).values({
      invoiceId: doc.invoiceId,
      ...file,
      inboundDocumentId: doc.id,
      provenance: "original",
    });
    return "attached";
  }
  return "gone";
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
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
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
    // Read without a lock to learn the target; the lock order is the target
    // first, then the record, and the link is checked again under both.
    const [peek] = await tx
      .select({
        expenseId: inboundDocuments.matchedExpenseId,
        invoiceId: inboundDocuments.matchedInvoiceId,
        documentId: inboundDocuments.documentId,
      })
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, docId),
          eq(inboundDocuments.orgId, orgId),
          inArray(inboundDocuments.status, LINKED),
        ),
      );
    // Only a document of a kind the readers know is attached to.
    const [target] =
      peek?.documentId && documentKinds.length
        ? await tx
            .select({ kind: documents.kind })
            .from(documents)
            .where(
              and(
                eq(documents.orgId, orgId),
                eq(documents.id, peek.documentId),
              ),
            )
        : [];
    const documentId =
      target && documentKinds.includes(target.kind as Kind)
        ? peek.documentId
        : null;
    const locked = documentId
      ? await lockRecordAndTarget(tx, orgId, {
          rowId: docId,
          target: { documentId },
        })
      : peek?.expenseId
        ? await lockRecordAndTarget(tx, orgId, {
            rowId: docId,
            target: { expenseId: peek.expenseId },
          })
        : peek?.invoiceId
          ? await lockRecordAndTarget(tx, orgId, {
              rowId: docId,
              target: { invoiceId: peek.invoiceId },
            })
          : null;
    if (!locked) return "gone";
    const doc = {
      id: locked.row.id,
      filePath: locked.row.filePath,
      expenseId: locked.row.matchedExpenseId,
      invoiceId: locked.row.matchedInvoiceId,
      documentId: documentId ? locked.row.documentId : null,
    };
    if (
      !(LINKED as number[]).includes(locked.row.status) ||
      doc.expenseId !== peek.expenseId ||
      doc.invoiceId !== peek.invoiceId ||
      doc.documentId !== documentId
    ) {
      return "gone";
    }
    if (doc.filePath) return "already_has_file";

    const result = await attachToTarget(tx, orgId, doc, file);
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

/** True when the expense or invoice a source row is linked to already holds any file. */
export async function linkedTargetHasFile(
  orgId: string,
  docId: string,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<boolean> {
  if (!isUuid(docId)) return false;
  const [doc] = await db
    .select({
      documentId: inboundDocuments.documentId,
      expenseId: inboundDocuments.matchedExpenseId,
      invoiceId: inboundDocuments.matchedInvoiceId,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  if (doc?.documentId && documentKinds.length) {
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
  if (doc?.expenseId) {
    const [row] = await db
      .select({ id: expenseAttachments.id })
      .from(expenseAttachments)
      .innerJoin(expenses, eq(expenses.id, expenseAttachments.expenseId))
      .where(
        and(
          eq(expenseAttachments.expenseId, doc.expenseId),
          eq(expenses.orgId, orgId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }
  if (doc?.invoiceId) {
    const [row] = await db
      .select({ id: invoiceAttachments.id })
      .from(invoiceAttachments)
      .innerJoin(invoices, eq(invoices.id, invoiceAttachments.invoiceId))
      .where(
        and(
          eq(invoiceAttachments.invoiceId, doc.invoiceId),
          eq(invoices.orgId, orgId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }
  return false;
}
