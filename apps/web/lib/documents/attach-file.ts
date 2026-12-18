import { createHash } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  expenseAttachments,
  expenses,
  inboundDocuments,
  invoiceAttachments,
  invoices,
  INBOUND_DOCUMENT_PDF_STATE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { storeSourceFile } from "@/lib/expenses";
import { isUuid } from "./ids";
import { lockRecordAndTarget, type Tx } from "./link";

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
 * Adds the `original` attachment to the expense or invoice the row is linked
 * to, unless the target already has any file. The caller holds the target's lock.
 */
async function attachToTarget(
  tx: Tx,
  doc: { id: string; expenseId: string | null; invoiceId: string | null },
  file: FileFacts,
): Promise<"attached" | "skipped_user_file" | "gone"> {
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
 * Stores bytes as the original file of a linked source row and attaches it to
 * the linked expense or invoice. One transaction re-reads the row under a row
 * lock, so two runs attach one file, and a file the user added meanwhile wins
 * (the bytes are dropped). A row that was deleted, ignored or unlinked in the
 * meantime gives "gone". The content-keyed blob under `sources/` is kept in
 * those cases, as for other deleted source rows. With `markFetched` the PDF
 * state becomes `fetched` in the same transaction, so a crash cannot leave a
 * stored file with a state that still says pending.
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
    // Read without a lock to learn the target; the lock order is the target
    // first, then the record, and the link is checked again under both.
    const [peek] = await tx
      .select({
        expenseId: inboundDocuments.matchedExpenseId,
        invoiceId: inboundDocuments.matchedInvoiceId,
      })
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, docId),
          eq(inboundDocuments.orgId, orgId),
          inArray(inboundDocuments.status, LINKED),
        ),
      );
    const locked = peek?.expenseId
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
    };
    if (
      !(LINKED as number[]).includes(locked.row.status) ||
      doc.expenseId !== peek.expenseId ||
      doc.invoiceId !== peek.invoiceId
    ) {
      return "gone";
    }
    if (doc.filePath) return "already_has_file";

    const result = await attachToTarget(tx, doc, file);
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
): Promise<boolean> {
  if (!isUuid(docId)) return false;
  const [doc] = await db
    .select({
      expenseId: inboundDocuments.matchedExpenseId,
      invoiceId: inboundDocuments.matchedInvoiceId,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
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
