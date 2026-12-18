import {
  and,
  eq,
  inArray,
  ne,
  or,
  TransactionRollbackError,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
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
  await tx
    .insert(documentFlags)
    .values({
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
    })
    .onConflictDoNothing();
}

const { DISMISSED, RESOLVED } = DOCUMENT_FLAG_STATUS;

type SuggestedFlag = {
  id: string;
  expenseId: string | null;
  relatedExpenseId: string | null;
  inboundDocumentId: string | null;
};

/** Whether the draft is still as the engine made it (see `isUntouchedDraft`), read under its lock. */
async function draftIsUntouched(
  tx: Tx,
  orgId: string,
  draft: { id: string; updatedAt: Date },
  rows: InboundDocument[],
  rowId: string,
  stored: unknown,
): Promise<boolean> {
  const files = await tx
    .select({ rowId: expenseAttachments.inboundDocumentId })
    .from(expenseAttachments)
    .where(eq(expenseAttachments.expenseId, draft.id));
  return isUntouchedDraft(
    draft,
    typeof stored === "string" ? stored : null,
    {
      rowIds: rows.map((r) => r.id),
      attachmentRowIds: files.map((f) => f.rowId),
    },
    rowId,
  );
}

/**
 * Moves every record of the draft to the older expense (each file is attached
 * once, the values stay) and deletes the draft with what hangs on it. No file
 * deletion is queued: the stored files now belong to the older expense. False
 * when a record cannot be linked, and the caller rolls back.
 */
async function moveRecordAndDeleteDraft(
  tx: Tx,
  orgId: string,
  rows: InboundDocument[],
  ids: { draftId: string; olderId: string; flagId: string },
  afterLink?: AfterLink,
): Promise<boolean> {
  await tx
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      matchedExpenseId: null,
      linkMethod: null,
    })
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        inArray(
          inboundDocuments.id,
          rows.map((r) => r.id),
        ),
      ),
    );
  const method = INBOUND_DOCUMENT_LINK_METHOD.ENTERED;
  for (const row of rows) {
    if (!(await linkDocumentToExpense(tx, orgId, row, ids.olderId, method))) {
      return false;
    }
    await afterLink?.(tx, row, ids.olderId);
  }
  // Every other card about the draft, open or handled (a cancelled record, a
  // later suggestion that named it), now names the expense that stays.
  const ofDraft = (col: AnyPgColumn) =>
    and(
      eq(documentFlags.orgId, orgId),
      ne(documentFlags.id, ids.flagId),
      eq(col, ids.draftId),
    );
  await tx
    .update(documentFlags)
    .set({ expenseId: ids.olderId })
    .where(ofDraft(documentFlags.expenseId));
  await tx
    .update(documentFlags)
    .set({ relatedExpenseId: ids.olderId })
    .where(ofDraft(documentFlags.relatedExpenseId));
  // The replaced-lines notes of the draft have no foreign key to it.
  await tx
    .delete(activities)
    .where(
      and(
        eq(activities.orgId, orgId),
        eq(activities.entityType, ENTITY_TYPE.EXPENSE),
        eq(activities.entityId, ids.draftId),
        eq(activities.type, ACTIVITY_TYPE.EXPENSE_LINES_REPLACED),
      ),
    );
  await tx
    .delete(expenses)
    .where(and(eq(expenses.id, ids.draftId), eq(expenses.orgId, orgId)));
  return true;
}

/**
 * "Same document" and "Different" on a suggestion card. "Different" only
 * closes the card. "Same document" works while the draft is untouched; an
 * edited draft is refused (`draft_edited`) and the card stays. One
 * transaction, locks in the order of `deleteExpense`: both expenses by id,
 * then the record, then the card. A second click or tab finds the card closed
 * and is `not_found`.
 */
export async function resolveSuggested(
  orgId: string,
  flag: SuggestedFlag,
  action: "same_document" | "different",
  afterLink?: AfterLink,
): Promise<ResolveFlagResult> {
  if (action === "different") {
    const closed = await closeFlag(db, orgId, flag.id, DISMISSED);
    return { kind: closed ? "dismissed" : "not_found" };
  }
  const { expenseId: draftId, relatedExpenseId: olderId } = flag;
  if (!draftId || !olderId || draftId === olderId || !flag.inboundDocumentId) {
    return { kind: "not_found" };
  }
  const rowId = flag.inboundDocumentId;
  return db
    .transaction(async (tx): Promise<ResolveFlagResult> => {
      const draft = await lockBoth(tx, orgId, draftId, olderId);
      if (!draft) return { kind: "not_found" };
      const rows = await tx
        .select()
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.orgId, orgId),
            eq(inboundDocuments.matchedExpenseId, draftId),
          ),
        )
        .orderBy(inboundDocuments.id)
        .for("update");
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
      if (!rows.some((r) => r.id === rowId) || !open) {
        return { kind: "not_found" };
      }
      const stored = (open.detail as { draftUpdatedAt?: unknown } | null)
        ?.draftUpdatedAt;
      if (!(await draftIsUntouched(tx, orgId, draft, rows, rowId, stored))) {
        return { kind: "unsupported", reason: "draft_edited" };
      }
      if (!(await closeFlag(tx, orgId, flag.id, RESOLVED))) {
        return { kind: "not_found" };
      }
      const ids = { draftId, olderId, flagId: flag.id };
      if (!(await moveRecordAndDeleteDraft(tx, orgId, rows, ids, afterLink))) {
        return tx.rollback();
      }
      return { kind: "resolved" };
    })
    .catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) {
        return { kind: "not_found" } as const;
      }
      throw err;
    });
}

/** Locks both expenses in id order; the draft, or null when either is gone. */
async function lockBoth(
  tx: Tx,
  orgId: string,
  draftId: string,
  olderId: string,
) {
  let draft = null;
  for (const id of [draftId, olderId].sort()) {
    const found = await lockExpense(tx, orgId, id);
    if (!found) return null;
    if (id === draftId) draft = found;
  }
  return draft;
}
