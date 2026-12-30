import {
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  inboundDocuments,
  type InboundDocument,
} from "@opentab/db/schema";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { InvalidContentError, PeriodClosedError } from "@/lib/books";
import { billHeldBy, prepareBillFromRecord, type BillPlan } from "./bill-draft";
import { applyReconciled, type ApplyResult, type ReconciledDoc } from "./apply";
import { claimAndFill, insertKeyedDraft, type ClaimOptions } from "./claim";
import { createFlag } from "./create-flag";
import {
  baseCurrency,
  canDraftWithRealRate,
  draftKeyFor,
  plannedTotals,
  type DraftPlan,
} from "./draft-expense";
import { raiseAmountMismatch } from "./amount-mismatch";
import { identityOfRow } from "./identity";
import { savedPaidProof } from "./incomplete";
import {
  ignoreStillUnmatched,
  hasIgnoredSibling,
  SAME_UID_AS_IGNORED,
} from "./ignore-row";
import type { IngestOptions } from "./ingest";
import { methodOfVia } from "./link-method";
import { withOrgLock } from "./lock";
import { prepareSlot, type AfterLink } from "./missing-vat";
import { isReceivedCreditNoteRow, isTransmittedPurchase } from "./purchase";
import { reconcileDocument } from "./reconcile";
import { candidatesOf, type FlagCandidate } from "./create-flag";
import type {
  Decision,
  Difference,
  DocumentIdentity,
  ReviewReason,
  Target,
} from "./reconcile-types";
import { raiseSourceReview } from "./source-review";
import { raiseSuggestion } from "./suggest";
import type { IngestOutcome } from "./types";

type Review = Extract<Decision, { kind: "review" }>;
type ExpenseTarget = { type: "expense"; id: string; document?: true };

const firstExpense = (targets: Target[]): ExpenseTarget | null => {
  const found = targets.find((t) => t.type === "expense");
  if (found?.type !== "expense") return null;
  return {
    type: "expense",
    id: found.id,
    ...("document" in found && { document: true as const }),
  };
};

/**
 * Review card for a purchase decision; null when it names no expense. Records
 * with a review reason never reach this; settleSourceReview takes them.
 */
export function reviewFlagOf(decision: Review): {
  kind: "possible_duplicate" | "amount_mismatch";
  target: ExpenseTarget;
  differences: Difference[];
  reason: ReviewReason;
  candidates: FlagCandidate[];
} | null {
  const target = firstExpense(decision.candidates);
  if (!target) return null;
  const differs =
    decision.reason === "values_differ" || decision.reason === "source_differs";
  return {
    kind: differs
      ? DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH
      : DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
    target,
    differences: decision.differences,
    reason: decision.reason,
    candidates: candidatesOf(decision),
  };
}

export interface WriteRequest {
  choice: { kind: "new" } | { kind: "link"; target: Target };
  method: string;
  /** Needed when the choice makes a new expense. */
  plan: DraftPlan | null;
  claim: ClaimOptions;
  afterLink?: AfterLink;
  /** The saved total of a file nobody read; only the "Create expense" button. */
  amount?: string | null;
  key: string;
  identity?: DocumentIdentity;
  /** The older expense a new draft may be: its card is raised in the booking's transaction. */
  suggestion?: { expenseId: string; document?: true };
}

/**
 * Single write of a stored purchase row: new expense under key, or a link. A
 * new draft whose key an earlier record holds reports as linked.
 */
export async function writeRow(
  orgId: string,
  row: InboundDocument,
  req: WriteRequest,
): Promise<ApplyResult> {
  let reused = false;
  const hooks = {
    ...req.claim,
    afterLink: req.afterLink,
  };
  const { plan, suggestion } = req;
  const doc: ReconciledDoc = {
    entity: "expense",
    identity: req.identity ?? identityOfRow(row),
    insert: async (tx, key) => {
      if (!plan) throw new Error("A new expense needs a plan");
      const withCard: DraftPlan = suggestion
        ? {
            ...plan,
            afterInsert: async (inTx, expense) => {
              await plan.afterInsert?.(inTx, expense);
              await raiseSuggestion(
                inTx,
                orgId,
                { rowId: row.id, amount: row.amount ?? "0" },
                expense.id,
                suggestion.expenseId,
                suggestion.document,
              );
            },
          }
        : plan;
      return insertKeyedDraft(tx, orgId, row, withCard, key, req.method, {
        ...hooks,
        suggestionOf: suggestion?.expenseId,
        suggestionOfBill: suggestion?.document === true,
        onReuse: () => {
          reused = true;
        },
      });
    },
    link: async (tx, id) => {
      const result = await claimAndFill(tx, orgId, row, id, req.method, {
        ...hooks,
        ...(req.amount !== undefined && { amount: req.amount }),
      });
      return result === "linked" ? id : { failed: result };
    },
  };
  const result = await applyReconciled(db, orgId, doc, {
    resolve: req.choice,
    idempotencyKey: req.key,
  });
  return result.kind === "created" && reused
    ? { kind: "linked", id: result.id }
    : result;
}

/** The expense or bill a decision points at, if any; a review record only names it. */
const candidateTarget = (decision: Decision): ExpenseTarget | null =>
  firstExpense(
    decision.kind === "link"
      ? [decision.target]
      : decision.kind === "review"
        ? decision.candidates
        : [],
  );

async function settleSourceReviewLocked(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const candidate =
    row.direction === INBOUND_DOCUMENT_DIRECTION.PURCHASE
      ? candidateTarget(await reconcileDocument(db, orgId, identityOfRow(row)))
      : null;
  // Cancelled before it was first seen: nothing for a person to decide.
  if (!candidate && options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(db, orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  const flagId = await raiseSourceReview(db, orgId, row, candidate);
  return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
}

/**
 * A record with a review reason is never matched, linked or drafted: it gets
 * its own card, naming the user's matching expense, and a person decides.
 */
export function settleSourceReview(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  return withOrgLock(orgId, () =>
    settleSourceReviewLocked(orgId, row, options),
  );
}

const flagged = (row: InboundDocument, flagId: string): IngestOutcome => ({
  kind: "flagged",
  inboundDocumentId: row.id,
  flagIds: [flagId],
});

const docOf = (row: InboundDocument) => ({
  id: row.id,
  amount: row.amount ?? "0",
  bookedVat: row.bookedVat,
});

/** The card of a decision that needs a person, or null when it names no expense. */
async function flagDecision(
  orgId: string,
  row: InboundDocument,
  decision: Decision,
): Promise<IngestOutcome | null> {
  if (decision.kind === "review") {
    const flag = reviewFlagOf(decision);
    if (!flag) return null;
    const id = await createFlag(db, orgId, flag.kind, flag.target, {
      ...docOf(row),
      differences: flag.differences,
      reason: flag.reason,
      candidates: flag.candidates,
    });
    return flagged(row, id);
  }
  return null;
}

type Choice = WriteRequest["choice"];

/** What to write: a link, or a new expense for `new` and for a waiting record. */
export function choiceOf(decision: Decision): Choice {
  return decision.kind === "link"
    ? { kind: "link", target: decision.target }
    : { kind: "new" };
}

const needsDraft = (choice: Choice) =>
  choice.kind === "new" || choice.target.type === "source";

/** Why a row that needs a draft gets none now, or null when it may be drafted. */
async function notDrafted(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome | null> {
  const stay =
    options.manualOnly ||
    !!options.ignoreIfUnmatched ||
    (isReceivedCreditNoteRow(row) && !options.prepare) ||
    !(await canDraftWithRealRate(db, orgId, {
      currency: row.currency,
      issueDate: row.issueDate ?? today(),
    }));
  if (!stay) return null;
  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(db, orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  return { kind: "unmatched", inboundDocumentId: row.id };
}

const today = () => new Date().toISOString().slice(0, 10);

/** The provider's plan when it has one for the record, else one line as stated. */
const planOf = (
  row: InboundDocument,
  options: IngestOptions,
): Promise<DraftPlan | null> =>
  options.prepare ? options.prepare(row) : prepareBillOfRow(row);

/** The bill plan of a stored row as its own fields state it. */
export async function prepareBillOfRow(
  row: InboundDocument,
): Promise<{ bill: BillPlan }> {
  const record = { ...row, issueDate: row.issueDate ?? today() };
  const base = await baseCurrency(db, row.orgId);
  const plan = await prepareBillFromRecord(db, row.orgId, record, base);
  return { bill: { ...plan, paid: fileProofOf(row) } };
}

/** What pays a mailed file's new bill by itself: the proof approved when it was read. */
function fileProofOf(row: InboundDocument): BillPlan["paid"] {
  if (row.source !== INBOUND_DOCUMENT_SOURCE.MAILBOX) return null;
  const proof = savedPaidProof(row.rawPayloadJson);
  return proof ? { origin: "file", proof } : null;
}

/** A card for a write the books refused: against the expense it names, or on the row alone. */
async function flagRefusal(
  orgId: string,
  row: InboundDocument,
  decision: Review,
  plan: DraftPlan | null,
): Promise<IngestOutcome> {
  const flag = reviewFlagOf(decision);
  if (flag) {
    const id = await createFlag(db, orgId, flag.kind, flag.target, {
      ...docOf(row),
      differences: flag.differences,
      reason: flag.reason,
      candidates: flag.candidates,
    });
    return flagged(row, id);
  }
  // A fresh draft that would book other VAT than the record states.
  const raised = await db.transaction((tx) =>
    raiseAmountMismatch(tx, orgId, {
      expenseId: null,
      inboundDocumentId: row.id,
      documentAmount: row.amount ?? "0",
      canonicalAmount: plan ? plannedTotals(plan).total : null,
      documentVat: row.bookedVat,
      canonicalVat: plan ? plannedTotals(plan).taxAmount : null,
      reason: "draft_vat_differs",
    }),
  );
  return flagged(row, raised.id);
}

function outcomeOf(
  row: InboundDocument,
  result: ApplyResult,
): IngestOutcome | Review {
  if (result.kind === "created" && !result.replayed) {
    return { kind: "created", inboundDocumentId: row.id, expenseId: result.id };
  }
  if (result.kind === "linked" || result.kind === "created") {
    return { kind: "linked", inboundDocumentId: row.id, expenseId: result.id };
  }
  if (result.kind === "review") return result.decision;
  return { kind: "unmatched", inboundDocumentId: row.id };
}

async function settleLocked(
  orgId: string,
  given: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  // The row is read again in the turn: one settled meanwhile is not settled twice.
  const [row] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, given.id),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      ),
    );
  if (!row) return { kind: "duplicate", inboundDocumentId: given.id };
  if (row.direction !== INBOUND_DOCUMENT_DIRECTION.PURCHASE) {
    throw new Error("Only a purchase becomes an expense");
  }
  if (await hasIgnoredSibling(db, orgId, row)) {
    await ignoreStillUnmatched(db, orgId, row.id, SAME_UID_AS_IGNORED);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  // A person voided the bill of this document: a new copy stays refused.
  if ((await billHeldBy(db, orgId, draftKeyFor(row)))?.gone) {
    await ignoreStillUnmatched(db, orgId, row.id, "user_deleted");
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  const { fill, slot } = prepareSlot(options.afterLink, row);
  const decision = await reconcileDocument(db, orgId, identityOfRow(row), {
    fillProposal: fill ?? undefined,
  });
  const card = await flagDecision(orgId, row, decision);
  if (card) return card;

  // A review that names only waiting records books this one as new.
  const choice = choiceOf(decision);
  const draft = needsDraft(choice);
  if (draft) {
    const stay = await notDrafted(orgId, row, options);
    if (stay) return stay;
  }
  const plan = draft ? await planOf(row, options) : null;
  if (draft && !plan) return settleSourceReview(orgId, row, options);

  const written = writeRow(orgId, row, {
    choice,
    method:
      decision.kind === "link"
        ? methodOfVia(decision.via)
        : INBOUND_DOCUMENT_LINK_METHOD.NEW,
    plan,
    claim: {},
    afterLink: slot,
    key: draftKeyFor(row),
    suggestion: decision.kind === "new" ? decision.suggestion : undefined,
  });
  const result = await written.catch((e: unknown) => keptInInbox(e, row));
  if (!result) return { kind: "unmatched", inboundDocumentId: row.id };
  const done = outcomeOf(row, result);
  if (!("reason" in done)) return done;
  return flagRefusal(orgId, row, done, plan);
}

/**
 * A bill the books refuse stays in the inbox, and the row says why: dated in a
 * closed period, or unpaid and naming nobody to owe.
 */
async function keptInInbox(
  error: unknown,
  row: InboundDocument,
): Promise<null> {
  const buildFailure =
    error instanceof PeriodClosedError
      ? "period_closed"
      : error instanceof InvalidContentError &&
          error.code === "supplier_required"
        ? "supplier_required"
        : null;
  if (!buildFailure) throw error;
  await db
    .update(inboundDocuments)
    .set({ buildFailure, updatedAt: new Date() })
    .where(
      and(
        eq(inboundDocuments.id, row.id),
        eq(inboundDocuments.orgId, row.orgId),
      ),
    );
  return null;
}

/**
 * Settles UNMATCHED rows with no review reason: ignore, flag, link, or book.
 * Caller holds the org's turn; this takes it again (re-entrant). Submits
 * nothing to a tax system.
 */
export function settlePurchase(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  return withOrgLock(orgId, () => settleLocked(orgId, row, options));
}
