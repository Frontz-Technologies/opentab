import { and, eq, type SQL } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions as submissions,
  creditNotes,
  CREDIT_NOTE_STATUS,
  documents,
  invoices,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import { ENTITY_TYPE } from "@/lib/entities";

/** The document a send, a cancel or a failed check belongs to. */
export type SubmissionTarget =
  { invoiceId: string } | { creditNoteId: string } | { documentId: string };

/** A cancelled or draft invoice is never sent. */
export const UNSENDABLE_INVOICE_STATUSES: number[] = [
  INVOICE_STATUS.CANCELLED,
  INVOICE_STATUS.DRAFT,
];

/** A cancelled or draft credit note is never sent. */
export const UNSENDABLE_CREDIT_NOTE_STATUSES: number[] = [
  CREDIT_NOTE_STATUS.CANCELLED,
  CREDIT_NOTE_STATUS.DRAFT,
];

/** The row filter of the target's attempts (the organisation is added by the caller). */
export function targetWhere(target: SubmissionTarget): SQL {
  if ("invoiceId" in target) return eq(submissions.invoiceId, target.invoiceId);
  if ("creditNoteId" in target) {
    return eq(submissions.creditNoteId, target.creditNoteId);
  }
  return eq(submissions.documentId, target.documentId);
}

/** The id columns of a new attempt row: the target's one set, the others null. */
export function targetColumns(target: SubmissionTarget) {
  return {
    invoiceId: "invoiceId" in target ? target.invoiceId : null,
    creditNoteId: "creditNoteId" in target ? target.creditNoteId : null,
    documentId: "documentId" in target ? target.documentId : null,
  };
}

/** The entity an activity entry about this target is written on. */
export function targetEntity(target: SubmissionTarget) {
  if ("invoiceId" in target) {
    return { entityType: ENTITY_TYPE.INVOICE, entityId: target.invoiceId };
  }
  if ("creditNoteId" in target) {
    return {
      entityType: ENTITY_TYPE.CREDIT_NOTE,
      entityId: target.creditNoteId,
    };
  }
  return { entityType: ENTITY_TYPE.DOCUMENT, entityId: target.documentId };
}

/**
 * Locks the document row and says whether it can still be sent. A cancel waits
 * for the lock, so after this returns true inside a transaction no cancel can
 * land before the attempt row is written. A document is sendable while issued
 * by OpenTab and not deleted.
 */
export async function lockSendable(
  db: Db,
  orgId: string,
  target: SubmissionTarget,
): Promise<boolean> {
  if ("documentId" in target) {
    const [row] = await db
      .select({
        status: documents.status,
        issuer: documents.issuer,
        deletedAt: documents.deletedAt,
      })
      .from(documents)
      .where(
        and(eq(documents.id, target.documentId), eq(documents.orgId, orgId)),
      )
      .for("update");
    return (
      row !== undefined &&
      row.status === "issued" &&
      row.issuer === "opentab" &&
      row.deletedAt === null
    );
  }
  if ("creditNoteId" in target) {
    const [row] = await db
      .select({ status: creditNotes.status })
      .from(creditNotes)
      .where(
        and(
          eq(creditNotes.id, target.creditNoteId),
          eq(creditNotes.orgId, orgId),
        ),
      )
      .for("update");
    return (
      row !== undefined && !UNSENDABLE_CREDIT_NOTE_STATUSES.includes(row.status)
    );
  }
  const [row] = await db
    .select({ status: invoices.status })
    .from(invoices)
    .where(and(eq(invoices.id, target.invoiceId), eq(invoices.orgId, orgId)))
    .for("update");
  return row !== undefined && !UNSENDABLE_INVOICE_STATUSES.includes(row.status);
}
