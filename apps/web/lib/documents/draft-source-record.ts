import { and, eq, exists, ne, notExists } from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  claimDraftAndLink,
  inOneTransaction,
  KeyedDraftMismatchError,
  linkAndFill,
  openFlagOn,
  type ClaimOptions,
  type FreshOutcome,
} from "./claim";
import {
  canDraftWithRealRate,
  prepareExpenseFromRecord,
  type DraftableRecord,
} from "./draft-expense";
import { closeFlag } from "./close-flag";
import { canBecomeExpense } from "./expense-source";
import { raiseAmountMismatch } from "./flags";
import { savedTotal } from "./incomplete";
import { isUuid } from "./ids";
import { createFlag } from "./ingest";
import { withOrgLock } from "./lock";
import { findCanonicalMatch } from "./match";
import {
  prepareSlot,
  type AfterLink,
  type PreparedVatFill,
} from "./missing-vat";
import { purchaseNeedsPerson, purchaseSupplier } from "./purchase";
import { readStateOf } from "./read-state";
import { effectiveSourceDate } from "./source-date";
import { SOURCE_RECORD_KIND } from "./types";

export { openFlagOn };

/** Why a stored source record cannot be turned into an expense. */
export type NotDraftableReason =
  | "issued"
  | "credit_note"
  | "credit_currency"
  | "credit_totals"
  | "currency"
  | "incomplete"
  | "reading"
  | "flagged"
  /** VAT on a reverse-charge document: a person decides, nothing is drafted. */
  | "reverse_charge_vat"
  /** A possible duplicate was just found and flagged by this call. */
  | "duplicate_found"
  /** The same document was found with a different total: the difference is flagged. */
  | "amount_mismatch";

export type CreateFromSourceResult =
  | { kind: "created"; expenseId: string }
  // The same document already was an expense: the record is linked to it.
  | { kind: "exists"; expenseId: string }
  | { kind: "not_found" }
  | { kind: "unsupported"; reason: NotDraftableReason };

export const USER_IGNORED_REASON = "user_ignored";

/**
 * Drafts an expense from a stored, still unmatched source record, with the
 * same drafting code ingest uses, and links the record to it.
 *
 * Only received invoices and receipts qualify, and the purchases the business
 * recorded as buyer (their supplier is the issuer). A credit note, an issued
 * record (a sale), a record in a currency with no usable exchange rate and a record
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
 * new is drafted; `exists` then carries the existing expense's id. For an
 * unread file the saved total is compared, or, with none, only the supplier
 * and the number. `afterLink` fills that expense in as for any other link; if
 * the VAT still differs from the record's, the link is undone and flagged. When the totals
 * differ, an `amount_mismatch` flag shows the difference and the call says
 * `amount_mismatch`. When the match is not sure (a missing date), a
 * `possible_duplicate` flag is raised and the call says `duplicate_found`:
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
  options: { closeFlagId?: string; afterLink?: AfterLink } = {},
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

/** A row nobody could read: no amount or no date. */
const isUnread = (row: InboundDocument) => !row.amount || !row.issueDate;

/** Why this row cannot become an expense at all, or null. */
function refusalFor(
  row: InboundDocument,
  isPurchase: boolean,
  needsPerson: boolean,
): CreateFromSourceResult | null {
  if (needsPerson) return { kind: "unsupported", reason: "reverse_charge_vat" };
  if (!canBecomeExpense(row.source) && !isPurchase) {
    return { kind: "unsupported", reason: "issued" };
  }
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    return { kind: "unsupported", reason: "credit_note" };
  }
  if (!isUnread(row)) return null;
  if (row.source !== INBOUND_DOCUMENT_SOURCE.MAILBOX) {
    return { kind: "unsupported", reason: "incomplete" };
  }
  return readStateOf(row, new Date()) === "reading"
    ? { kind: "unsupported", reason: "reading" }
    : null;
}

async function hasOpenFlag(orgId: string, rowId: string): Promise<boolean> {
  const [flagged] = await db
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, rowId),
        eq(inboundDocuments.orgId, orgId),
        exists(openFlagOn(orgId)),
      ),
    );
  return Boolean(flagged);
}

/** What the steps after the checks share. */
interface Draft {
  orgId: string;
  row: InboundDocument;
  record: DraftableRecord;
  unread: boolean;
  saved: string | null;
  claim: ClaimOptions;
  afterLink?: AfterLink;
  fillProposal?: PreparedVatFill;
}

async function createLocked(
  orgId: string,
  inboundDocumentId: string,
  options: { closeFlagId?: string; afterLink?: AfterLink },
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
  // A purchase the business recorded names its issuer as supplier; the stored
  // counterparty may still be the business itself.
  const supplier = await purchaseSupplier(row);
  const refused = refusalFor(
    row,
    supplier !== null,
    await purchaseNeedsPerson(row),
  );
  if (refused) return refused;
  if (!options.closeFlagId && (await hasOpenFlag(orgId, row.id))) {
    return { kind: "unsupported", reason: "flagged" };
  }

  const unread = isUnread(row);
  const saved = unread ? savedTotal(row.rawPayloadJson) : null;
  const { fill, slot } = prepareSlot(options.afterLink, row);
  const draft: Draft = {
    orgId,
    row,
    unread,
    saved,
    record: {
      ...row,
      ...(supplier && {
        counterpartyName: supplier.name,
        counterpartyTaxId: supplier.taxId,
      }),
      amount: row.amount ?? saved ?? "0.00",
      issueDate: row.issueDate ?? effectiveSourceDate(row),
    },
    claim: { closeFlagId: options.closeFlagId, wasUnread: row.amount === null },
    afterLink: slot,
    fillProposal: fill ?? undefined,
  };
  // The user who says "not a duplicate" about an unread file has settled the
  // match: it is not asked again.
  if (!(unread && options.closeFlagId)) {
    const settled = await settleByMatch(draft);
    if (settled) return settled;
  }
  return draftAndLink(draft);
}

/**
 * The same document may already be an expense, from another source: link to
 * it. When the totals differ, an `amount_mismatch` flag shows the difference;
 * for an unread file that is only maybe the same document, a
 * `possible_duplicate` flag is raised instead, so a person decides. Null when
 * nothing matches (or, for a read record, nothing sure): draft a new expense.
 */
async function settleByMatch(d: Draft): Promise<CreateFromSourceResult | null> {
  const { orgId, row } = d;
  let sure = false;
  let match = await findCanonicalMatch(orgId, row.id, {
    ...matchOptions(row, d.saved),
    fillProposal: d.fillProposal,
  });
  if (match.kind === "linked") {
    if (match.target.type !== "expense") {
      return { kind: "unsupported", reason: "issued" };
    }
    const target = match.target.id;
    // No amount was read, so the link must not lock the expense's amount.
    const method =
      row.amount === null ? INBOUND_DOCUMENT_LINK_METHOD.ENTERED : match.method;
    const linked = await linkAndFill(orgId, row, target, method, {
      ...d.claim,
      afterLink: d.afterLink,
      amount: row.amount ?? d.saved,
    });
    if (linked === "linked") return { kind: "exists", expenseId: target };
    if (linked === "lost") return { kind: "not_found" };
    match = { kind: "amount_mismatch", target: match.target };
    sure = true;
  }
  // "Not a duplicate" settles an unsure match, not a sure one that failed.
  if (match.kind !== "none" && (sure || d.unread || !d.claim.closeFlagId)) {
    // Totals differ: show the difference and let the user decide. The other
    // kinds are not sure enough to link, and a second expense would be a copy.
    const mismatch = match.kind === "amount_mismatch";
    await createFlag(
      orgId,
      mismatch
        ? DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH
        : DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      match.target,
      { id: row.id, amount: d.record.amount, bookedVat: row.bookedVat },
    );
    if (sure) await closeNamedFlag(d);
    return {
      kind: "unsupported",
      reason: mismatch ? "amount_mismatch" : "duplicate_found",
    };
  }
  return null;
}

/**
 * The rollback that raised an amount_mismatch card also undid the claim's
 * close of the flag the user settled. Close it now, but only while the row has
 * another open amount_mismatch card: an already handled one leaves it open.
 */
async function closeNamedFlag(d: Draft): Promise<void> {
  const named = d.claim.closeFlagId;
  if (!named) return;
  const [open] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, d.orgId),
        eq(documentFlags.inboundDocumentId, d.row.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        ne(documentFlags.id, named),
      ),
    )
    .limit(1);
  if (open) await closeFlag(db, d.orgId, named, DOCUMENT_FLAG_STATUS.RESOLVED);
}

/** Makes the draft, claims the row and links them, in one transaction. */
async function draftAndLink(d: Draft): Promise<CreateFromSourceResult> {
  const { orgId, row, record, unread } = d;
  const usable = await canDraftWithRealRate(orgId, record);
  if (!unread && !usable) return { kind: "unsupported", reason: "currency" };
  // Without a usable rate the read number would be taken in the wrong
  // currency: the user types the amount instead.
  const fallback = row.amount === null ? { amount: "0.00" } : {};
  const prepared = await prepareExpenseFromRecord(
    orgId,
    usable ? record : { ...record, ...fallback, currency: null },
  );
  const method = unread
    ? INBOUND_DOCUMENT_LINK_METHOD.ENTERED
    : INBOUND_DOCUMENT_LINK_METHOD.NEW;
  let expenseId: string | null = null;
  let keyedId: string | undefined;
  const outcome: FreshOutcome = {};
  try {
    expenseId = await inOneTransaction((tx) =>
      claimDraftAndLink(
        tx,
        orgId,
        row,
        prepared,
        method,
        { ...d.claim, afterLink: d.afterLink },
        outcome,
      ),
    );
  } catch (err) {
    if (!(err instanceof KeyedDraftMismatchError)) throw err;
    keyedId = err.expenseId;
  }
  if (keyedId || outcome.freshMismatch) {
    // A reusable keyed draft, or else the fresh one, would book a different
    // VAT: flag the row and leave it unmatched.
    if (keyedId) {
      await createFlag(
        orgId,
        DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        { type: "expense", id: keyedId },
        { id: row.id, amount: d.record.amount, bookedVat: row.bookedVat },
      );
    } else {
      await db.transaction((tx) =>
        raiseAmountMismatch(tx, orgId, {
          expenseId: null,
          inboundDocumentId: row.id,
          documentAmount: d.record.amount,
          canonicalAmount: null,
          documentVat: row.bookedVat,
          canonicalVat: prepared.totals.taxAmount,
        }),
      );
    }
    await closeNamedFlag(d);
    return { kind: "unsupported", reason: "amount_mismatch" };
  }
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
