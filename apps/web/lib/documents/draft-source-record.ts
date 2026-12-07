import { and, eq, exists, notExists } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  DOCUMENT_FLAG_KIND,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  claimAndLink,
  claimDraftAndLink,
  inOneTransaction,
  openFlagOn,
  type ClaimOptions,
} from "./claim";
import {
  canDraftWithRealRate,
  prepareExpenseFromRecord,
  type DraftableRecord,
} from "./draft-expense";
import { canBecomeExpense } from "./expense-source";
import { savedTotal } from "./incomplete";
import { isUuid } from "./ids";
import { createFlag } from "./ingest";
import { withOrgLock } from "./lock";
import { findCanonicalMatch } from "./match";
import { readStateOf } from "./read-state";
import { effectiveSourceDate } from "./source-date";
import { SOURCE_RECORD_KIND } from "./types";

export { openFlagOn };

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

/**
 * Drafts an expense from a stored, still unmatched source record, with the
 * same drafting code ingest uses, and links the record to it.
 *
 * Only received invoices and receipts qualify. A credit note, an issued
 * record, a record in a currency with no usable exchange rate and a record
 * from a source other than the mailbox without an amount or date come back
 * `unsupported` with the reason. A record with an open flag is refused too,
 * unless `closeFlagId` names that flag: it is then closed in the same
 * transaction as the link.
 *
 * A mailbox file nobody could read (no amount or date) is drafted with what
 * was read (the supplier, number and a total that looked right), 0.00 if
 * nothing, so the user types or checks the amount. The date is the
 * document's, else the mail's, else the fetch day. A currency that is unknown
 * or has no rate becomes the organisation's. The link method `entered` keeps
 * the amount editable. It is refused while the file is still being read.
 *
 * Runs in the organisation's turn (`withOrgLock`), like ingest, and asks
 * `findCanonicalMatch` first. When the same document already is an expense
 * (it arrived another way), the record is linked to that expense and nothing
 * new is drafted; `created` then carries the existing expense's id. For an
 * unread file the saved total is compared, or, with none, only the supplier
 * and the number. When the match is not sure (a missing date, another
 * total), a `possible_duplicate` flag is raised and the call says `flagged`:
 * "Not a duplicate" calls again with `closeFlagId` and drafts without the
 * match. When the turn does not come in time it throws `OrgLockTimeoutError`
 * and nothing has changed.
 *
 * Safe against a double click and two tabs, and against the reader saving its
 * amount at the same time. The row is read again inside the turn, and the
 * draft, the claim of the row and the link are one transaction: a failure at
 * any step leaves no draft and no change. The claim only succeeds while the
 * row is still unmatched (and, for an unread file, still without an amount).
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

/** What the match may compare, for a row that has no amount yet. */
function matchOptions(row: InboundDocument, saved: string | null) {
  if (row.amount !== null) return {};
  return saved ? { amount: saved } : { amountUnknown: true };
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
  const unread = !row.amount || !row.issueDate;
  if (unread && row.source !== INBOUND_DOCUMENT_SOURCE.MAILBOX) {
    return { kind: "unsupported", reason: "incomplete" };
  }
  if (unread && readStateOf(row, new Date()) === "reading") {
    return { kind: "unsupported", reason: "reading" };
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

  const saved = unread ? savedTotal(row.rawPayloadJson) : null;
  const record: DraftableRecord = {
    ...row,
    amount: row.amount ?? saved ?? "0.00",
    issueDate: row.issueDate ?? effectiveSourceDate(row),
  };
  const claim: ClaimOptions = {
    closeFlagId: options.closeFlagId,
    wasUnread: row.amount === null,
  };

  // The same document may already be an expense, from another source. The
  // user who says "not a duplicate" about an unread file has settled this.
  if (!(unread && options.closeFlagId)) {
    const match = await findCanonicalMatch(
      orgId,
      row.id,
      matchOptions(row, saved),
    );
    if (match.kind === "linked") {
      if (match.target.type !== "expense") {
        return { kind: "unsupported", reason: "issued" };
      }
      const target = match.target.id;
      const linked = await inOneTransaction(async (tx) =>
        (await claimAndLink(tx, orgId, row, target, match.method, claim))
          ? target
          : null,
      );
      return linked
        ? { kind: "created", expenseId: linked }
        : { kind: "not_found" };
    }
    if (unread && match.kind !== "none") {
      // Not sure enough to link, and a second expense would be a copy:
      // the user decides, with the flag's own actions.
      await createFlag(
        orgId,
        DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        match.target.id,
        { id: row.id, amount: record.amount },
      );
      return { kind: "unsupported", reason: "flagged" };
    }
  }

  const usable = await canDraftWithRealRate(orgId, record);
  if (!unread && !usable) return { kind: "unsupported", reason: "currency" };
  // Without a usable rate the read number would be taken in the wrong
  // currency: the user types the amount instead.
  const fallback = row.amount === null ? { amount: "0.00" } : {};
  const prepared = await prepareExpenseFromRecord(
    orgId,
    usable ? record : { ...record, ...fallback, currency: null },
  );
  const expenseId = await inOneTransaction((tx) =>
    claimDraftAndLink(
      tx,
      orgId,
      row,
      prepared,
      unread
        ? INBOUND_DOCUMENT_LINK_METHOD.ENTERED
        : INBOUND_DOCUMENT_LINK_METHOD.NEW,
      claim,
    ),
  );
  return expenseId ? { kind: "created", expenseId } : { kind: "not_found" };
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
