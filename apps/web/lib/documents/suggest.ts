import { and, eq, ne, or, TransactionRollbackError } from "drizzle-orm";
import {
  activities,
  documentFlags,
  expenseAttachments,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { lockExpense } from "@/lib/expenses";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { closeFlag } from "./close-flag";
import type { ResolveFlagResult } from "./flags";
import { linkDocumentToExpense, type Tx } from "./link";
import type { AfterLink } from "./missing-vat";
import { insertOpenFlag } from "./open-flag";
import { isUntouchedDraft } from "./untouched-draft";

/**
 * Raises the "possibly the same as" card for a draft just booked from `row`,
 * in the booking's own transaction: no draft without its card. Nothing is
 * raised when the record already has an open card (one open card per record,
 * so the amount mismatch of a draft wins) or had a suggestion before, or when
 * the older expense is gone. `draftUpdatedAt` is read after the insert: it
 * is what "untouched" is judged against when the card is settled.
 */
export async function raiseSuggestion(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  draftId: string,
  olderId: string,
): Promise<void> {
  const [existing] = await tx
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, row.id),
        or(
          eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
          eq(documentFlags.kind, DOCUMENT_FLAG_KIND.SUGGESTED_MATCH),
        ),
      ),
    )
    .limit(1);
  if (existing) return;
  const olderExpense = await lockExpense(tx, orgId, olderId);
  if (!olderExpense) return;
  const [draft] = await tx
    .select({ updatedAt: expenses.updatedAt })
    .from(expenses)
    .where(and(eq(expenses.id, draftId), eq(expenses.orgId, orgId)));
  if (!draft) return;
  await insertOpenFlag(tx, {
    orgId,
    kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
    expenseId: draftId,
    relatedExpenseId: olderId,
    inboundDocumentId: row.id,
    detailJson: {
      documentAmount: row.amount ?? "0",
      canonicalAmount: olderExpense.total,
      reason: "suggested",
      draftUpdatedAt: draft.updatedAt.toISOString(),
    },
  });
}

type SuggestedFlag = {
  id: string;
  expenseId: string | null;
  relatedExpenseId: string | null;
  inboundDocumentId: string | null;
};

/**
 * "Same document" and "Different" on a suggestion card. "Different" only
 * closes the card. "Same document" moves the record to the older expense (the
 * file is attached once, the values stay) and deletes the draft, but only
 * while the draft is untouched; an edited draft is refused (`draft_edited`)
 * and the card stays. One transaction, locks in the order of `deleteExpense`:
 * both expenses by id, then the record, then the card. A second click or a
 * second tab finds the card closed and is `not_found`. The draft's stored
 * file now belongs to the older expense, so no file deletion is queued.
 */
export async function resolveSuggested(
  orgId: string,
  flag: SuggestedFlag,
  action: "same_document" | "different",
  afterLink?: AfterLink,
): Promise<ResolveFlagResult> {
  if (action === "different") {
    const closed = await closeFlag(
      db,
      orgId,
      flag.id,
      DOCUMENT_FLAG_STATUS.DISMISSED,
    );
    return closed ? { kind: "dismissed" } : { kind: "not_found" };
  }
  const { expenseId: draftId, relatedExpenseId: olderId } = flag;
  if (!draftId || !olderId || !flag.inboundDocumentId) {
    return { kind: "not_found" };
  }
  const rowId = flag.inboundDocumentId;
  return db
    .transaction(async (tx): Promise<ResolveFlagResult> => {
      const locked = new Map<string, { updatedAt: Date }>();
      for (const id of [draftId, olderId].sort()) {
        const found = await lockExpense(tx, orgId, id);
        if (!found) return { kind: "not_found" };
        locked.set(id, found);
      }
      const [row] = await tx
        .select()
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.id, rowId),
            eq(inboundDocuments.orgId, orgId),
          ),
        )
        .for("update");
      if (
        !row ||
        row.status !== INBOUND_DOCUMENT_STATUS.MATCHED ||
        row.matchedExpenseId !== draftId
      ) {
        return { kind: "not_found" };
      }
      const [open] = await tx
        .select({ detail: documentFlags.detailJson })
        .from(documentFlags)
        .where(
          and(
            eq(documentFlags.id, flag.id),
            eq(documentFlags.orgId, orgId),
            eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
          ),
        )
        .for("update");
      if (!open) return { kind: "not_found" };

      const stored = (open.detail as { draftUpdatedAt?: unknown } | null)
        ?.draftUpdatedAt;
      const linkedRows = await tx
        .select({ id: inboundDocuments.id })
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.orgId, orgId),
            eq(inboundDocuments.matchedExpenseId, draftId),
          ),
        );
      const files = await tx
        .select({ rowId: expenseAttachments.inboundDocumentId })
        .from(expenseAttachments)
        .where(eq(expenseAttachments.expenseId, draftId));
      const untouched = isUntouchedDraft(
        locked.get(draftId)!,
        typeof stored === "string" ? stored : null,
        {
          rowIds: linkedRows.map((r) => r.id),
          attachmentRowIds: files.map((f) => f.rowId),
        },
        rowId,
      );
      if (!untouched) return { kind: "unsupported", reason: "draft_edited" };

      if (
        !(await closeFlag(tx, orgId, flag.id, DOCUMENT_FLAG_STATUS.RESOLVED))
      ) {
        return { kind: "not_found" };
      }
      await tx
        .update(inboundDocuments)
        .set({
          status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
          matchedExpenseId: null,
          linkMethod: null,
        })
        .where(
          and(
            eq(inboundDocuments.id, rowId),
            eq(inboundDocuments.orgId, orgId),
          ),
        );
      if (
        !(await linkDocumentToExpense(
          tx,
          orgId,
          row,
          olderId,
          INBOUND_DOCUMENT_LINK_METHOD.ENTERED,
        ))
      ) {
        return tx.rollback();
      }
      await afterLink?.(tx, row, olderId);
      // The replaced-lines notes of the draft have no foreign key to it.
      await tx
        .delete(activities)
        .where(
          and(
            eq(activities.orgId, orgId),
            eq(activities.entityType, ENTITY_TYPE.EXPENSE),
            eq(activities.entityId, draftId),
            eq(activities.type, ACTIVITY_TYPE.EXPENSE_LINES_REPLACED),
          ),
        );
      await tx
        .delete(expenses)
        .where(
          and(
            eq(expenses.id, draftId),
            eq(expenses.orgId, orgId),
            ne(expenses.id, olderId),
          ),
        );
      return { kind: "resolved" };
    })
    .catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) {
        return { kind: "not_found" } as const;
      }
      throw err;
    });
}
