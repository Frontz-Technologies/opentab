import {
  and,
  eq,
  exists,
  notExists,
  sql,
  TransactionRollbackError,
} from "drizzle-orm";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { closeFlag } from "./close-flag";
import { canDraftWithRealRate, createExpenseFromRecord } from "./draft-expense";
import { canBecomeExpense } from "./expense-source";
import { isUuid } from "./ids";
import { linkDocumentToExpense } from "./link";
import { withOrgLock } from "./lock";
import { findCanonicalMatch } from "./match";
import { SOURCE_RECORD_KIND } from "./types";

/** Why a stored source record cannot be turned into an expense. */
export type NotDraftableReason =
  | "issued"
  | "credit_note"
  | "currency"
  | "incomplete"
  | "flagged";

export type CreateFromSourceResult =
  | { kind: "created"; expenseId: string }
  | { kind: "not_found" }
  | { kind: "unsupported"; reason: NotDraftableReason };

export const USER_IGNORED_REASON = "user_ignored";

/** Subquery: an open flag of this org on the outer `inbound_document` row. */
export const openFlagOn = (orgId: string) =>
  db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, inboundDocuments.id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );

/**
 * Drafts an expense from a stored, still unmatched source record, with the
 * same drafting code ingest uses, and links the record to it.
 *
 * Only received invoices and receipts qualify. A credit note, an issued
 * record, a record without an amount or date, and a record in a currency
 * with no usable exchange rate come back `unsupported` with the reason.
 * A record with an open flag is refused too, unless `closeFlagId` names that
 * flag: it is then closed in the same transaction as the link.
 *
 * Runs in the organisation's turn (`withOrgLock`), like ingest, and asks
 * `findCanonicalMatch` first. When the same document already is an expense
 * (it arrived another way), the record is linked to that expense and nothing
 * new is drafted; `created` then carries the existing expense's id. When the
 * turn does not come in time it throws `OrgLockTimeoutError`, and nothing
 * has changed.
 *
 * Safe against a double click and two tabs. Calls of one organisation take
 * turns, and the row is read again inside the turn: the second call finds it
 * already matched and reports `not_found`. The claim step stays as a guard
 * for a change made outside the turn, and then drops the draft it made.
 */
export async function createExpenseFromSourceRecord(
  orgId: string,
  inboundDocumentId: string,
  options: { closeFlagId?: string } = {},
): Promise<CreateFromSourceResult> {
  if (!isUuid(inboundDocumentId)) return { kind: "not_found" };
  return withOrgLock(orgId, () =>
    createLocked(orgId, inboundDocumentId, options),
  );
}

/** Claims the row, closes the flag if asked, and links; false when it lost. */
async function claimAndLink(
  orgId: string,
  row: InboundDocument,
  expenseId: string,
  method: string,
  closeFlagId: string | undefined,
): Promise<boolean> {
  return db
    .transaction(async (tx) => {
      const claimed = await tx
        .update(inboundDocuments)
        .set({ updatedAt: new Date() })
        .where(
          and(
            eq(inboundDocuments.id, row.id),
            eq(inboundDocuments.orgId, orgId),
            eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
            // A flag raised since the early check still blocks the claim.
            closeFlagId ? undefined : notExists(openFlagOn(orgId)),
          ),
        )
        .returning({ id: inboundDocuments.id });
      if (claimed.length === 0) return tx.rollback();
      if (
        closeFlagId &&
        !(await closeFlag(
          tx,
          orgId,
          closeFlagId,
          DOCUMENT_FLAG_STATUS.RESOLVED,
        ))
      ) {
        return tx.rollback();
      }
      const linked = await linkDocumentToExpense(
        tx,
        orgId,
        row,
        expenseId,
        method,
      );
      if (!linked) return tx.rollback();
      return true;
    })
    .catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) return false;
      throw err;
    });
}

async function createLocked(
  orgId: string,
  inboundDocumentId: string,
  options: { closeFlagId?: string },
): Promise<CreateFromSourceResult> {
  const [row] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      ),
    );
  if (!row) return { kind: "not_found" };

  if (!canBecomeExpense(row.source)) {
    return { kind: "unsupported", reason: "issued" };
  }
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    return { kind: "unsupported", reason: "credit_note" };
  }
  if (!row.amount || !row.issueDate) {
    return { kind: "unsupported", reason: "incomplete" };
  }
  if (!options.closeFlagId) {
    const [flagged] = await db
      .select({ id: inboundDocuments.id })
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, row.id),
          eq(inboundDocuments.orgId, orgId),
          exists(openFlagOn(orgId)),
        ),
      );
    if (flagged) return { kind: "unsupported", reason: "flagged" };
  }

  // The same document may already be an expense, from another source.
  const match = await findCanonicalMatch(orgId, row.id);
  if (match.kind === "linked") {
    if (match.target.type !== "expense") {
      return { kind: "unsupported", reason: "issued" };
    }
    const expenseId = match.target.id;
    const linked = await claimAndLink(
      orgId,
      row,
      expenseId,
      match.method,
      options.closeFlagId,
    );
    return linked ? { kind: "created", expenseId } : { kind: "not_found" };
  }

  const record = { ...row, amount: row.amount, issueDate: row.issueDate };
  if (!(await canDraftWithRealRate(orgId, record))) {
    return { kind: "unsupported", reason: "currency" };
  }

  const expenseId = await createExpenseFromRecord(orgId, record);
  const dropDraft = () =>
    db
      .delete(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  // Any failure or lost race leaves no unlinked draft behind.
  const linked = await claimAndLink(
    orgId,
    row,
    expenseId,
    INBOUND_DOCUMENT_LINK_METHOD.NEW,
    options.closeFlagId,
  ).catch(async (err: unknown) => {
    await dropDraft();
    throw err;
  });
  if (!linked) {
    await dropDraft();
    return { kind: "not_found" };
  }
  return { kind: "created", expenseId };
}

/**
 * Marks an unmatched source record as ignored so it leaves the to-do list.
 * Allowed for every kind and side, credit notes and issued records included.
 * One conditional update: it only touches a row of this org that is still
 * unmatched and has no open flag, so a second call or a stale tab returns
 * `not_found` and changes nothing.
 */
export async function ignoreSourceRecord(
  orgId: string,
  inboundDocumentId: string,
): Promise<"ignored" | "not_found"> {
  if (!isUuid(inboundDocumentId)) return "not_found";
  const updated = await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: USER_IGNORED_REASON,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        notExists(openFlagOn(orgId)),
      ),
    )
    .returning({ id: inboundDocuments.id });
  return updated.length > 0 ? "ignored" : "not_found";
}
