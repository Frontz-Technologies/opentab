import { and, eq } from "drizzle-orm";
import { inboundDocuments, INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";
import { isUuid } from "./ids";
import type { Tx } from "./link";

export const USER_DELETED_REASON = "user_deleted";

/**
 * Call inside the delete transaction, before the canonical row is removed.
 * The foreign key would otherwise null the link and leave the source row
 * MATCHED with no target. Marking it IGNORED makes later ingests of the same
 * record return `ignored` instead of drafting it again. The stored source
 * file is kept.
 *
 * Only rows linked to the target are marked. A source row that merely has an
 * open flag on the target (no link) stays UNMATCHED when the target is
 * deleted, so a real document never drops out of the exceptions list.
 */
export async function markSourceRecordsDeleted(
  tx: Tx,
  orgId: string,
  target: { expenseId?: string; invoiceId?: string; creditNoteId?: string },
): Promise<void> {
  const link = isUuid(target.expenseId)
    ? eq(inboundDocuments.matchedExpenseId, target.expenseId)
    : isUuid(target.invoiceId)
      ? eq(inboundDocuments.matchedInvoiceId, target.invoiceId)
      : isUuid(target.creditNoteId)
        ? eq(inboundDocuments.matchedCreditNoteId, target.creditNoteId)
        : null;
  if (!link) return;

  await tx
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: USER_DELETED_REASON,
      updatedAt: new Date(),
    })
    .where(and(eq(inboundDocuments.orgId, orgId), link));
}

/**
 * Call inside the delete transaction of an expense a save made, before the
 * row is removed: the records linked to it wait again (UNMATCHED) and a later
 * save or sync can link them. Unlike `markSourceRecordsDeleted`, a person
 * did not delete anything.
 */
export async function releaseSourceRecords(
  tx: Tx,
  orgId: string,
  expenseId: string,
): Promise<void> {
  await tx
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      matchedExpenseId: null,
      linkMethod: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.matchedExpenseId, expenseId),
      ),
    );
}
