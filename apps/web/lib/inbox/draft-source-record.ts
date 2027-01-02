import type { SourceBill } from "./source-bill";
import { and, eq, exists, notExists } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  inboxItems,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  DOCUMENT_FLAG_KIND,
  type InboxItem,
  type DocumentFlagKind,
} from "@opentab/db/schema";
import { InvalidContentError, PeriodClosedError } from "@/lib/books";
import { billHeldBy } from "./bill-draft";
import { openFlagOn } from "./claim";
import { draftKeyFor, plannedTotals, type DraftPlan } from "./draft-expense";
import { canBecomeExpense } from "./expense-source";
import { raiseAmountMismatch } from "./amount-mismatch";
import { savedTotal } from "./incomplete";
import { identityOfRow } from "./identity";
import { isUuid } from "./ids";
import { cancelMarkOf } from "./stored-payload";
import { createFlag, type FlagCandidate } from "./create-flag";
import { methodOfVia } from "./link-method";
import { takeOrgTurn } from "./lock";
import { findSubmittedSale } from "./match";
import { SOURCE_REVIEW_REASON } from "./types";
import { prepareSlot, type AfterLink } from "./missing-vat";
import { chooseForNotDuplicate } from "./not-duplicate-choice";
import { isReceivedCreditNoteRow, isTransmittedPurchase } from "./purchase";
import { readStateOf } from "./read-state";
import { reconcileDocument } from "./reconcile";
import type { Decision, Difference, ReviewReason } from "./reconcile-types";
import { planRecord, type RecordPlan } from "./record-plan";
import { writeRow } from "./apply";
import { reviewFlagOf } from "./settle-purchase";
import { isCredit } from "./document-kind";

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
  | "cancelled_at_source"
  | "flagged"
  | "source_review"
  /** The record could not be read: Sync now reads it again. */
  | "invalid_source"
  | "build_period_closed"
  | "build_exemption_reason"
  | "build_kept_back"
  | "build_currency"
  | "build_org_currency"
  | "build_number_conflict"
  | "build_totals"
  | "build_vat_without_rate"
  | "build_decimals"
  | "duplicate_found"
  | "amount_mismatch"
  /** "Same document" found the new expense edited: it stays, and the person decides. */
  | "draft_edited"
  /** The two bills cannot be merged: paid in parts, a payment that does not fit, another currency. */
  | "merge_refused"
  /** Payments or credits on the bill are above the total the record states. */
  | "total_below_committed"
  /** An unpaid bill, and nobody is named to owe. */
  | "supplier_required"
  /** The card was answered before. */
  | "already_settled";

/** The provider's reading of a stored record, or the reason it cannot be booked. */
export type PrepareFromRow = (
  row: InboxItem,
) => Promise<SourceBill | { refused: NotDraftableReason }>;

export interface CreateFromSourceOptions {
  /** The open flag the person settles; closed in the write's transaction. */
  closeFlagId?: string;
  /** The expense on that flag; "Not a duplicate" never links back to it. */
  rejectedDocumentId?: string | null;
  afterLink?: AfterLink;
  /** Made by `planBillFromRecord` before the write; a new bill needs it. */
  plan?: RecordPlan | null;
}

export type CreateFromSourceResult =
  /** The record changed since its plan was made: nothing was written. */
  | { kind: "changed" }
  | { kind: "created"; documentId: string }
  // The same document already was an expense: the record is linked to it.
  | { kind: "exists"; documentId: string }
  | { kind: "not_found" }
  | { kind: "unsupported"; reason: NotDraftableReason };

const USER_IGNORED_REASON = "user_ignored";

/**
 * Books a stored, unmatched source record as a bill and links it. One that
 * cannot be booked (or has an open flag other than `closeFlagId`) is `unsupported`.
 *
 * A mailbox file nobody could read is only ever linked, with link method
 * `entered`; a new bill for it is typed in the bill form.
 *
 * A review that names an expense raises a card instead and the call says
 * `duplicate_found` or `amount_mismatch`.
 *
 * With `closeFlagId` ("Not a duplicate") the choice goes through
 * `chooseForNotDuplicate`: never a link back to `rejectedDocumentId`.
 *
 * Runs in the caller's transaction and the organisation's turn, and reads the
 * row inside it. The claim only succeeds while the row is still unmatched (an
 * unread file: still without an amount), so a double click or a parallel reader
 * save books nothing twice.
 */
export async function createBillFromRecord(
  tx: Db,
  orgId: string,
  inboxItemId: string,
  options: CreateFromSourceOptions = {},
): Promise<CreateFromSourceResult> {
  if (!isUuid(inboxItemId)) return { kind: "not_found" };
  await takeOrgTurn(tx, orgId);
  return createLocked(tx, orgId, inboxItemId, options);
}

/** The plan of an unmatched record that can be drafted, or null. */
export const planBillFromRecord = (
  orgId: string,
  inboxItemId: string,
  prepare: PrepareFromRow,
) =>
  planRecord(
    orgId,
    inboxItemId,
    prepare,
    (row) => row.status === INBOX_ITEM_STATUS.UNMATCHED && !refusalFor(row),
  );

/** No amount or no date: nobody could read the file. */
const isUnread = (row: InboxItem) => !row.amount || !row.issueDate;

const unsupported = (reason: NotDraftableReason): CreateFromSourceResult => ({
  kind: "unsupported",
  reason,
});

/** Why this row cannot become an expense at all, or null. */
function refusalFor(row: InboxItem): CreateFromSourceResult | null {
  if (row.reviewReason === SOURCE_REVIEW_REASON.INVALID_SOURCE) {
    return unsupported("invalid_source");
  }
  if (row.reviewReason !== null) return unsupported("source_review");
  if (cancelMarkOf(row.rawPayloadJson)) {
    return unsupported("cancelled_at_source");
  }
  if (!canBecomeExpense(row.source) && !isTransmittedPurchase(row)) {
    return unsupported("issued");
  }
  if (isCredit(row.kind)) {
    if (!isReceivedCreditNoteRow(row)) return unsupported("issued");
    // A mailed credit note has no lines to negate.
    if (row.source === INBOX_ITEM_SOURCE.MAILBOX) {
      return unsupported("credit_note");
    }
  }
  if (!isUnread(row)) return null;
  if (row.source !== INBOX_ITEM_SOURCE.MAILBOX) {
    return unsupported("incomplete");
  }
  return readStateOf(row, new Date()) === "reading"
    ? unsupported("reading")
    : null;
}

async function hasOpenFlag(
  db: Db,
  orgId: string,
  rowId: string,
): Promise<boolean> {
  const [flagged] = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.id, rowId),
        eq(inboxItems.orgId, orgId),
        exists(openFlagOn(db, orgId)),
      ),
    );
  return Boolean(flagged);
}

interface Draft {
  db: Db;
  orgId: string;
  row: InboxItem;
  options: CreateFromSourceOptions;
  unread: boolean;
  /** The total saved in an unread file's payload, if any. */
  saved: string | null;
  shown: string;
  /** The older expense a new draft may be (a card is raised with the draft). */
  suggestion?: { documentId: string };
  afterLink?: AfterLink;
}

type Choice = { kind: "new" } | { kind: "link"; target: Target; via: Via };
type Target = Extract<Decision, { kind: "link" }>["target"];
type Via = Extract<Decision, { kind: "link" }>["via"];
type Review = Extract<Decision, { kind: "review" }>;

async function createLocked(
  db: Db,
  orgId: string,
  inboxItemId: string,
  options: CreateFromSourceOptions,
): Promise<CreateFromSourceResult> {
  const [row] = await db
    .select()
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.id, inboxItemId),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
      ),
    );
  if (!row) return { kind: "not_found" };
  const refused = refusalFor(row);
  if (refused) return refused;
  if (!options.closeFlagId && (await hasOpenFlag(db, orgId, row.id))) {
    return unsupported("flagged");
  }
  if (
    !isReceivedCreditNoteRow(row) &&
    (await findSubmittedSale(
      db,
      orgId,
      row.externalRef,
      row.kind === "credit_note" ? "credit_note" : "invoice",
    ))
  ) {
    return unsupported("issued");
  }

  // A person voided the bill of this document: it is not booked again.
  const key = draftKeyFor(row, { own: !!options.closeFlagId });
  if ((await billHeldBy(db, orgId, key))?.gone) return { kind: "not_found" };

  const unread = isUnread(row);
  const saved = unread ? savedTotal(row.rawPayloadJson) : null;
  const { fill, slot } = prepareSlot(options.afterLink, row);
  const d: Draft = {
    db,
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
    db,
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

async function choose(d: Draft, decision: Decision): Promise<Step> {
  const { options } = d;
  if (options.closeFlagId) {
    return {
      choice: chooseForNotDuplicate(
        decision,
        options.rejectedDocumentId ?? null,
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

async function hold(
  d: Draft,
  kind: DocumentFlagKind,
  target: { type: "purchase"; id: string },
  why: {
    reason: ReviewReason;
    differences?: Difference[];
    candidates?: FlagCandidate[];
  },
): Promise<Step> {
  await createFlag(d.db, d.orgId, kind, target, {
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

/**
 * The bill a person asked for. A file nobody read makes none here, whatever it
 * holds: its fields are typed in the bill form, and no bill is ever 0.00.
 */
async function planOf(d: Draft): Promise<DraftPlan | CreateFromSourceResult> {
  const { row, unread } = d;
  if (unread) return unsupported("incomplete");
  const { plan } = d.options;
  // Read before the turn was taken: a sync may have changed the record since.
  if (!plan || plan.plannedAt.getTime() !== row.updatedAt.getTime()) {
    return { kind: "changed" };
  }
  return "refused" in plan ? unsupported(plan.refused) : plan;
}

async function writeChoice(
  d: Draft,
  choice: Choice,
): Promise<CreateFromSourceResult> {
  const { db, orgId, row, options, unread } = d;
  const draft = choice.kind === "new" || choice.target.type === "source";
  let plan: DraftPlan | null = null;
  if (draft) {
    const planned = await planOf(d);
    if ("kind" in planned) return planned;
    plan = planned;
  }
  const entered = INBOX_ITEM_LINK_METHOD.ENTERED;
  const method =
    choice.kind === "link"
      ? row.amount === null
        ? entered
        : methodOfVia(choice.via)
      : unread
        ? entered
        : INBOX_ITEM_LINK_METHOD.NEW;
  const written = writeRow(db, orgId, row, {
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
  const result = await written.catch(refusedBooking);
  if (typeof result === "string") {
    if (result === "supplier_required")
      await waitForSupplier(db, orgId, row.id);
    return unsupported(result);
  }
  if (result.kind === "changed") return { kind: "not_found" };
  if (result.kind === "review") return refuse(d, result.decision, plan);
  // The row was linked to its own key's expense meanwhile: nothing left to do.
  if (result.kind === "created" && result.replayed)
    return { kind: "not_found" };
  return result.kind === "created"
    ? { kind: "created", documentId: result.id }
    : { kind: "exists", documentId: result.id };
}

/** Stored, so the inbox row offers "Name the supplier". */
async function waitForSupplier(
  db: Db,
  orgId: string,
  rowId: string,
): Promise<void> {
  await db
    .update(inboxItems)
    .set({ buildFailure: "supplier_required", updatedAt: new Date() })
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.id, rowId),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
      ),
    );
}

/** Why the books refused a bill the row can still be booked as later, else thrown on. */
function refusedBooking(error: unknown): NotDraftableReason {
  if (error instanceof PeriodClosedError) return "build_period_closed";
  if (
    error instanceof InvalidContentError &&
    error.code === "supplier_required"
  ) {
    return "supplier_required";
  }
  throw error;
}

/**
 * The write was refused after the check: the draft would book a different VAT.
 * The new card supersedes the settled flag, which the rollback left open.
 */
async function refuse(
  d: Draft,
  decision: Review,
  plan: DraftPlan | null,
): Promise<CreateFromSourceResult> {
  const { db, orgId, row } = d;
  const closeFlagId = d.options.closeFlagId;
  const flag = reviewFlagOf(decision);
  if (flag) {
    await createFlag(
      db,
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
        documentId: null,
        inboxItemId: row.id,
        documentAmount: d.shown,
        canonicalAmount: null,
        documentVat: row.bookedVat,
        canonicalVat: plan ? plannedTotals(plan).taxAmount : null,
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
 * In the organisation's turn, so a sync that has read the record cannot put a
 * card on it afterwards. A second call or a stale tab changes nothing.
 */
export async function ignoreSourceRecord(
  tx: Db,
  orgId: string,
  inboxItemId: string,
): Promise<"ignored" | "not_found"> {
  if (!isUuid(inboxItemId)) return "not_found";
  await takeOrgTurn(tx, orgId);
  const updated = await tx
    .update(inboxItems)
    .set({
      status: INBOX_ITEM_STATUS.IGNORED,
      buildFailure: null,
      ignoreReason: USER_IGNORED_REASON,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboxItems.id, inboxItemId),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
        notExists(openFlagOn(tx, orgId)),
      ),
    )
    .returning({ id: inboxItems.id });
  return updated.length > 0 ? "ignored" : "not_found";
}
