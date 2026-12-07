import {
  and,
  eq,
  exists,
  isNull,
  notExists,
  sql,
  TransactionRollbackError,
} from "drizzle-orm";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { closeFlag } from "./close-flag";
import {
  canDraftWithRealRate,
  createExpenseFromRecord,
  draftKeyFor,
  findDraftForRow,
  type DraftableRecord,
} from "./draft-expense";
import { canBecomeExpense } from "./expense-source";
import { savedTotal } from "./incomplete";
import { isUuid } from "./ids";
import { linkDocumentToExpense } from "./link";
import { findCanonicalMatch } from "./match";
import { readStateOf } from "./read-state";
import { effectiveSourceDate } from "./source-date";
import { SOURCE_RECORD_KIND } from "./types";

/** Why a stored source record cannot be turned into an expense. */
export type NotDraftableReason =
  | "issued"
  | "credit_note"
  | "currency"
  | "incomplete"
  | "reading"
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
 * Safe against a double click and two tabs. The link step claims the row only
 * while it is still unmatched, so of two parallel calls one wins and the
 * other removes the expense it just drafted and reports `not_found`.
 */
export async function createExpenseFromSourceRecord(
  orgId: string,
  inboundDocumentId: string,
  options: { closeFlagId?: string } = {},
): Promise<CreateFromSourceResult> {
  if (!isUuid(inboundDocumentId)) return { kind: "not_found" };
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
    return row.source === INBOUND_DOCUMENT_SOURCE.MAILBOX
      ? createExpenseFromUnreadRecord(orgId, row)
      : { kind: "unsupported", reason: "incomplete" };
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
  const record = { ...row, amount: row.amount, issueDate: row.issueDate };
  if (!(await canDraftWithRealRate(orgId, record))) {
    return { kind: "unsupported", reason: "currency" };
  }
  return draftAndLink(
    orgId,
    row,
    record,
    INBOUND_DOCUMENT_LINK_METHOD.NEW,
    options.closeFlagId,
  );
}

/**
 * A mailbox file nobody could read (no amount or date): drafts one expense
 * with whatever was read (the supplier, number and a total that looked
 * right), 0.00 if nothing, so the user types or checks the amount. The
 * date is the document's, else the mail's, else the fetch day. A currency
 * that is unknown or has no rate becomes the organisation's. The link method
 * `entered` keeps the amount editable. Refused while the file is still being
 * read. A double click or two tabs give one expense.
 */
async function createExpenseFromUnreadRecord(
  orgId: string,
  row: InboundDocument,
): Promise<CreateFromSourceResult> {
  if (readStateOf(row, new Date()) === "reading") {
    return { kind: "unsupported", reason: "reading" };
  }
  const record = {
    ...row,
    amount: row.amount ?? savedTotal(row.rawPayloadJson) ?? "0.00",
    issueDate: row.issueDate ?? effectiveSourceDate(row),
  };
  // Never a second expense for a document the user already has: the saved
  // supplier, number and total are compared like a read record's.
  const saved = savedTotal(row.rawPayloadJson);
  if (row.amount === null && saved && row.counterpartyTaxId) {
    const match = await findCanonicalMatch(orgId, row.id, saved);
    if (match.kind !== "none") {
      return { kind: "unsupported", reason: "flagged" };
    }
  }
  const usable = await canDraftWithRealRate(orgId, record);
  // Without a usable rate the read number would be taken in the wrong
  // currency: the user types the amount instead.
  const fallback = row.amount === null ? { amount: "0.00" } : {};
  return draftAndLink(
    orgId,
    row,
    usable ? record : { ...record, ...fallback, currency: null },
    INBOUND_DOCUMENT_LINK_METHOD.ENTERED,
  );
}

/**
 * Drafts the expense and links the row to it. The link step claims the row
 * only while it is still unmatched (and, without `closeFlagId`, unflagged);
 * the losing call removes its own draft.
 */
async function draftAndLink(
  orgId: string,
  row: InboundDocument,
  record: DraftableRecord,
  method: string,
  closeFlagId?: string,
): Promise<CreateFromSourceResult> {
  // A draft left by a try whose link failed is reused, and never deleted here.
  const earlier = await findDraftForRow(orgId, row.id);
  const expenseId =
    earlier ??
    (await createExpenseFromRecord(orgId, record, draftKeyFor(row.id)));
  const dropDraft = async () => {
    if (earlier) return;
    // Two parallel calls share one keyed draft: the winner's link keeps it.
    const [taken] = await db
      .select({ id: inboundDocuments.id })
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.matchedExpenseId, expenseId),
        ),
      );
    if (taken) return;
    await db
      .delete(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  };
  const linked = await db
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
            // An unread file: the reader job may have saved its amount since.
            row.amount === null ? isNull(inboundDocuments.amount) : undefined,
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
      return linkDocumentToExpense(tx, orgId, row, expenseId, method);
    })
    .catch(async (err: unknown) => {
      // Any failure leaves no unlinked draft behind.
      await dropDraft();
      if (err instanceof TransactionRollbackError) return false;
      throw err;
    });

  if (!linked) {
    // Lost the race, or the flag was settled elsewhere: drop our own draft.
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
