import { and, eq } from "drizzle-orm";
import { inboundDocuments, INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";
import { isUuid } from "./ids";
import type { Tx } from "./link";

const USER_DELETED_REASON = "user_deleted";

/**
 * Call inside the delete transaction, before the canonical row is removed. The
 * FK would null the link, leaving the source MATCHED with no target. IGNORED
 * makes later ingests return `ignored` instead of drafting again. Only linked
 * rows are marked; an open flag alone stays UNMATCHED.
 */
export async function markSourceRecordsDeleted(
  tx: Tx,
  orgId: string,
  target: { expenseId?: string; documentId?: string },
): Promise<void> {
  const link = isUuid(target.documentId)
    ? eq(inboundDocuments.documentId, target.documentId)
    : isUuid(target.expenseId)
      ? eq(inboundDocuments.matchedExpenseId, target.expenseId)
      : null;
  if (!link) return;

  await tx
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      buildFailure: null,
      ignoreReason: USER_DELETED_REASON,
      updatedAt: new Date(),
    })
    .where(and(eq(inboundDocuments.orgId, orgId), link));
}

/**
 * Call inside the delete transaction of an expense a save made, before the
 * row is removed. Linked records return to UNMATCHED so a later save or sync can link them. Unlike
 * markSourceRecordsDeleted, a person did not delete anything.
 */
export async function releaseSourceRecords(
  tx: Tx,
  orgId: string,
  target: string | { documentId: string },
): Promise<void> {
  const link =
    typeof target === "string"
      ? eq(inboundDocuments.matchedExpenseId, target)
      : eq(inboundDocuments.documentId, target.documentId);
  await tx
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      matchedExpenseId: null,
      documentId: null,
      linkMethod: null,
      updatedAt: new Date(),
    })
    .where(and(eq(inboundDocuments.orgId, orgId), link));
}

/**
 * What an act on a document means for the synced records linked to it. A voided
 * purchase was refused by the user: its record is ignored. A deleted sale draft
 * says nothing about the sale, which took place: its record is free again, so
 * the next sync books it.
 */
export async function updateRecordsAfterAct(
  tx: Tx,
  orgId: string,
  act: { documentId: string; action: string; purchase: boolean },
): Promise<void> {
  const { documentId } = act;
  if (act.purchase && act.action === "void") {
    await markSourceRecordsDeleted(tx, orgId, { documentId });
  } else if (!act.purchase && act.action === "delete") {
    await releaseSourceRecords(tx, orgId, { documentId });
  }
}
