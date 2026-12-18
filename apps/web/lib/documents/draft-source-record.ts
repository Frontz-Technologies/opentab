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
import { openFlagOn } from "./claim";
import {
  canDraftWithRealRate,
  draftKeyFor,
  prepareExpenseFromRecord,
  type DraftPlan,
} from "./draft-expense";
import { canBecomeExpense } from "./expense-source";
import { raiseAmountMismatch } from "./flags";
import { savedTotal } from "./incomplete";
import { identityOfRow } from "./identity";
import { isUuid } from "./ids";
import { createFlag, type FlagCandidate } from "./create-flag";
import { methodOfVia } from "./link-method";
import { withOrgLock } from "./lock";
import { findSubmittedInvoice } from "./match";
import {
  prepareSlot,
  type AfterLink,
  type PreparedVatFill,
} from "./missing-vat";
import { chooseForNotDuplicate } from "./not-duplicate-choice";
import { isReceivedCreditNoteRow, isTransmittedPurchase } from "./purchase";
import { readStateOf } from "./read-state";
import { reconcileDocument } from "./reconcile";
import type { Decision, Difference, ReviewReason } from "./reconcile-types";
import { effectiveSourceDate } from "./source-date";
import { reviewFlagOf, writeRow } from "./settle-purchase";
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
  /** A record with a stored review reason: a person decides, nothing is drafted. */
  | "source_review"
  /** A possible duplicate was just found and flagged by this call. */
  | "duplicate_found"
  /** The same document was found with a different total: the difference is flagged. */
  | "amount_mismatch"
  /** "Same document" found the new expense edited: it stays, and the person decides. */
  | "draft_edited";

/** The provider's plan for a stored record, or the reason it cannot be booked. */
export type PrepareFromRow = (
  row: InboundDocument,
) => Promise<DraftPlan | { refused: NotDraftableReason }>;

export interface CreateFromSourceOptions {
  /** The open flag the person settles; closed in the transaction of the write. */
  closeFlagId?: string;
  /** The expense on that flag: "Not a duplicate" never links back to it. */
  rejectedExpenseId?: string | null;
  afterLink?: AfterLink;
  /** Plans a received credit note (negative lines); without it one is refused. Other records ignore it. */
  prepare?: PrepareFromRow;
}

export type CreateFromSourceResult =
  | { kind: "created"; expenseId: string }
  // The same document already was an expense: the record is linked to it.
  | { kind: "exists"; expenseId: string }
  | { kind: "not_found" }
  | { kind: "unsupported"; reason: NotDraftableReason };

export const USER_IGNORED_REASON = "user_ignored";

/**
 * Books a stored, still unmatched source record as an expense, through the
 * one write path (`writeRow`), and links the record to it.
 *
 * Only received invoices and receipts qualify, and the purchases the business
 * recorded as buyer (their supplier is the issuer). A received credit note
 * qualifies only when the caller passes `prepare` (a mailed one never does).
 * An issued record (a sale), a record with a stored review reason, a record in
 * a currency with no usable exchange rate and a record from a source other
 * than the mailbox without an amount or date come back `unsupported` with the
 * reason. A record with an open flag is refused too, unless `closeFlagId`
 * names that flag: it is then closed in the same transaction as the write.
 *
 * A mailbox file nobody could read (no amount or date) is booked with what
 * was read (the supplier, number and a total that looked right), 0.00 if
 * nothing, so the user types or checks the amount. The date is the
 * document's, else the mail's, else the fetch day. A currency that is unknown
 * or has no rate becomes the organisation's. The link method `entered` keeps
 * the amount editable. It is refused while the file is still being read.
 *
 * Runs in the organisation's turn (`withOrgLock`) and decides with
 * `reconcileDocument`. The same document may already be an expense: the record
 * is then linked and `exists` carries that expense's id. A review that names
 * an expense raises a card (`possible_duplicate`, or `amount_mismatch` when
 * the values differ) and the call says `duplicate_found` or `amount_mismatch`.
 * A review that names only waiting records books a new expense.
 *
 * With `closeFlagId` ("Not a duplicate") the person has rejected the card, so
 * the choice goes through `chooseForNotDuplicate`: a link only by UID or MARK
 * to an expense other than `rejectedExpenseId`, else a new expense under the
 * record's own key. When the turn does not come in time it throws
 * `OrgLockTimeoutError` and nothing has changed.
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
  options: CreateFromSourceOptions = {},
): Promise<CreateFromSourceResult> {
  if (!isUuid(inboundDocumentId)) return { kind: "not_found" };
  return withOrgLock(orgId, () =>
    createLocked(orgId, inboundDocumentId, options),
  );
}

/** A row nobody could read: no amount or no date. */
const isUnread = (row: InboundDocument) => !row.amount || !row.issueDate;

const unsupported = (reason: NotDraftableReason): CreateFromSourceResult => ({
  kind: "unsupported",
  reason,
});

/** Why this row cannot become an expense at all, or null. */
function refusalFor(
  row: InboundDocument,
  options: CreateFromSourceOptions,
): CreateFromSourceResult | null {
  if (row.reviewReason !== null) return unsupported("source_review");
  if (!canBecomeExpense(row.source) && !isTransmittedPurchase(row)) {
    return unsupported("issued");
  }
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    if (!isReceivedCreditNoteRow(row)) return unsupported("issued");
    // A mailed credit note has no lines to negate.
    if (!options.prepare || row.source === INBOUND_DOCUMENT_SOURCE.MAILBOX) {
      return unsupported("credit_note");
    }
  }
  if (!isUnread(row)) return null;
  if (row.source !== INBOUND_DOCUMENT_SOURCE.MAILBOX) {
    return unsupported("incomplete");
  }
  return readStateOf(row, new Date()) === "reading"
    ? unsupported("reading")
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
  options: CreateFromSourceOptions;
  unread: boolean;
  /** The total a file nobody read still shows, if any. */
  saved: string | null;
  /** The amount a card shows for this record. */
  shown: string;
  /** The older expense a new draft may be (a card is raised with the draft). */
  suggestion?: { expenseId: string };
  afterLink?: AfterLink;
}

type Choice = { kind: "new" } | { kind: "link"; target: Target; via: Via };
type Target = Extract<Decision, { kind: "link" }>["target"];
type Via = Extract<Decision, { kind: "link" }>["via"];
type Review = Extract<Decision, { kind: "review" }>;

async function createLocked(
  orgId: string,
  inboundDocumentId: string,
  options: CreateFromSourceOptions,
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
  const refused = refusalFor(row, options);
  if (refused) return refused;
  if (!options.closeFlagId && (await hasOpenFlag(orgId, row.id))) {
    return unsupported("flagged");
  }
  // An invoice OpenTab sent is not an expense.
  if (
    !isReceivedCreditNoteRow(row) &&
    (await findSubmittedInvoice(orgId, row.externalRef))
  ) {
    return unsupported("issued");
  }

  const unread = isUnread(row);
  const saved = unread ? savedTotal(row.rawPayloadJson) : null;
  const { fill, slot } = prepareSlot(options.afterLink, row);
  const d: Draft = {
    orgId,
    row,
    options,
    unread,
    saved,
    shown: row.amount ?? saved ?? "0.00",
    afterLink: slot,
  };
  // A file nobody read compares its saved total, or none.
  const identity = identityOfRow(row);
  const decision = await reconcileDocument(
    orgId,
    row.amount === null && saved
      ? { ...identity, amount: Math.abs(Number(saved)).toFixed(2) }
      : identity,
    { fillProposal: fill ?? undefined },
  );
  // "Not a duplicate" has already said the record is its own document.
  if (decision.kind === "new" && !options.closeFlagId) {
    d.suggestion = decision.suggestion;
  }
  const step = await choose(d, decision);
  return "stop" in step ? step.stop : writeChoice(d, step.choice);
}

type Step = { choice: Choice } | { stop: CreateFromSourceResult };
const NEW: Step = { choice: { kind: "new" } };

/** The write to make, or the card that stops it. */
async function choose(d: Draft, decision: Decision): Promise<Step> {
  const { row, options } = d;
  if (options.closeFlagId) {
    return {
      choice: chooseForNotDuplicate(
        decision,
        options.rejectedExpenseId ?? null,
      ),
    };
  }
  if (decision.kind === "review") {
    const flag = reviewFlagOf(decision);
    // A review that names only waiting records books this one as new.
    return flag ? hold(d, flag.kind, flag.target, flag) : NEW;
  }
  return decision.kind === "link"
    ? {
        choice: { kind: "link", target: decision.target, via: decision.via },
      }
    : NEW;
}

/** Raises the card of a decision a person must make, and refuses the write. */
async function hold(
  d: Draft,
  kind: string,
  target: { type: "expense"; id: string },
  why: {
    reason: ReviewReason;
    differences?: Difference[];
    candidates?: FlagCandidate[];
  },
): Promise<Step> {
  await createFlag(d.orgId, kind, target, {
    id: d.row.id,
    amount: d.shown,
    bookedVat: d.row.bookedVat,
    ...why,
  });
  const reason =
    kind === DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH
      ? "amount_mismatch"
      : "duplicate_found";
  return { stop: unsupported(reason) };
}

/** The plan of a new expense, or why none can be made. */
async function planOf(d: Draft): Promise<DraftPlan | CreateFromSourceResult> {
  const { orgId, row, options, unread } = d;
  const record = {
    ...row,
    amount: d.shown,
    issueDate: row.issueDate ?? effectiveSourceDate(row),
  };
  const usable = await canDraftWithRealRate(orgId, record);
  if (!unread && !usable) return unsupported("currency");
  // Only a credit note needs the provider's lines; the rest is one line.
  if (options.prepare && isReceivedCreditNoteRow(row)) {
    const plan = await options.prepare(row);
    return "refused" in plan ? unsupported(plan.refused) : plan;
  }
  // Without a usable rate the read number would be taken in the wrong
  // currency: the user types the amount instead.
  const fallback = row.amount === null ? { amount: "0.00" } : {};
  return {
    prepared: await prepareExpenseFromRecord(
      orgId,
      usable ? record : { ...record, ...fallback, currency: null },
    ),
  };
}

/** Writes the choice in one transaction and says what happened. */
async function writeChoice(
  d: Draft,
  choice: Choice,
): Promise<CreateFromSourceResult> {
  const { orgId, row, options, unread } = d;
  const draft = choice.kind === "new" || choice.target.type === "source";
  let plan: DraftPlan | null = null;
  if (draft) {
    const planned = await planOf(d);
    if ("kind" in planned) return planned;
    plan = planned;
  }
  const entered = INBOUND_DOCUMENT_LINK_METHOD.ENTERED;
  const method =
    choice.kind === "link"
      ? row.amount === null
        ? entered
        : methodOfVia(choice.via)
      : unread
        ? entered
        : INBOUND_DOCUMENT_LINK_METHOD.NEW;
  const result = await writeRow(orgId, row, {
    choice,
    method,
    plan,
    claim: { closeFlagId: options.closeFlagId, wasUnread: row.amount === null },
    afterLink: d.afterLink,
    // No amount was read, so a link must not lock the expense's amount.
    amount: choice.kind === "link" && row.amount === null ? d.saved : undefined,
    key: draftKeyFor(row, { own: !!options.closeFlagId }),
    suggestion: d.suggestion,
  });
  if (result.kind === "changed") return { kind: "not_found" };
  if (result.kind === "review") return refuse(d, result.decision, plan);
  // The row was linked to its own key's expense meanwhile: nothing left to do.
  if (result.kind === "created" && result.replayed)
    return { kind: "not_found" };
  return result.kind === "created"
    ? { kind: "created", expenseId: result.id }
    : { kind: "exists", expenseId: result.id };
}

/**
 * The write was refused after the check: a reusable or fresh draft would book
 * a different VAT. The card supersedes the flag the person settled, which the
 * rollback left open.
 */
async function refuse(
  d: Draft,
  decision: Review,
  plan: DraftPlan | null,
): Promise<CreateFromSourceResult> {
  const { orgId, row } = d;
  const closeFlagId = d.options.closeFlagId;
  const flag = reviewFlagOf(decision);
  if (flag) {
    await createFlag(
      orgId,
      flag.kind,
      flag.target,
      {
        id: row.id,
        amount: d.shown,
        bookedVat: row.bookedVat,
        differences: flag.differences,
        reason: flag.reason,
        candidates: flag.candidates,
      },
      closeFlagId,
    );
  } else {
    await db.transaction((tx) =>
      raiseAmountMismatch(tx, orgId, {
        expenseId: null,
        inboundDocumentId: row.id,
        documentAmount: d.shown,
        canonicalAmount: null,
        documentVat: row.bookedVat,
        canonicalVat: plan?.prepared.totals.taxAmount ?? null,
        reason: "draft_vat_differs",
        closeFlagId,
      }),
    );
  }
  return unsupported(
    flag?.kind === DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE
      ? "duplicate_found"
      : "amount_mismatch",
  );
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
