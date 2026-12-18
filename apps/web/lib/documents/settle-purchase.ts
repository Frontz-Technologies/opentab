import {
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  inboundDocuments,
  type InboundDocument,
} from "@opentab/db/schema";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { applyReconciled, type ApplyResult, type ReconciledDoc } from "./apply";
import { claimAndFill, insertKeyedDraft, type ClaimOptions } from "./claim";
import { createFlag } from "./create-flag";
import {
  canDraftWithRealRate,
  draftKeyFor,
  prepareExpenseFromRecord,
  type DraftPlan,
} from "./draft-expense";
import { raiseAmountMismatch } from "./flags";
import { identityOfRow } from "./identity";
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
type ExpenseTarget = { type: "expense"; id: string };

const firstExpense = (targets: Target[]): ExpenseTarget | null => {
  const found = targets.find((t) => t.type === "expense");
  return found?.type === "expense" ? { type: "expense", id: found.id } : null;
};

/**
 * The card a review decision of a purchase raises, or null when it names no
 * expense (only waiting records). A same document with other values is an
 * `amount_mismatch` for an invoice and a credit note alike. A record with a
 * review reason never reaches this (`settleSourceReview` takes it).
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
  suggestion?: { expenseId: string };
}

/**
 * The one write of a stored purchase row: a new expense under `key`, or a link
 * to an expense or a waiting record, through `applyReconciled`. A new draft
 * whose key an earlier record of the same document already holds is reported
 * as `linked`.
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
              );
            },
          }
        : plan;
      return insertKeyedDraft(tx, orgId, row, withCard, key, req.method, {
        ...hooks,
        suggestionOf: suggestion?.expenseId,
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
  const result = await applyReconciled(orgId, doc, {
    resolve: req.choice,
    idempotencyKey: req.key,
  });
  return result.kind === "created" && reused
    ? { kind: "linked", id: result.id }
    : result;
}

/** The expense a decision points at, if any; a review record only names it. */
const candidateExpenseId = (decision: Decision): string | null =>
  firstExpense(
    decision.kind === "link"
      ? [decision.target]
      : decision.kind === "review"
        ? decision.candidates
        : [],
  )?.id ?? null;

async function settleSourceReviewLocked(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const candidate =
    row.direction === INBOUND_DOCUMENT_DIRECTION.PURCHASE
      ? candidateExpenseId(await reconcileDocument(orgId, identityOfRow(row)))
      : null;
  // Cancelled before it was first seen: nothing for a person to decide.
  if (!candidate && options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  const flagId = await raiseSourceReview(orgId, row, candidate);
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
    const id = await createFlag(orgId, flag.kind, flag.target, {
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
    !(await canDraftWithRealRate(orgId, {
      currency: row.currency,
      issueDate: row.issueDate ?? today(),
    }));
  if (!stay) return null;
  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  return { kind: "unmatched", inboundDocumentId: row.id };
}

const today = () => new Date().toISOString().slice(0, 10);

async function planOf(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<DraftPlan | null> {
  if (options.prepare) return options.prepare(row);
  return {
    prepared: await prepareExpenseFromRecord(orgId, {
      ...row,
      issueDate: row.issueDate ?? today(),
      amount: row.amount ?? "0",
    }),
  };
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
    const id = await createFlag(orgId, flag.kind, flag.target, {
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
      canonicalAmount: plan?.prepared.totals.total ?? null,
      documentVat: row.bookedVat,
      canonicalVat: plan?.prepared.totals.taxAmount ?? null,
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
  if (await hasIgnoredSibling(orgId, row)) {
    await ignoreStillUnmatched(orgId, row.id, SAME_UID_AS_IGNORED);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  const { fill, slot } = prepareSlot(options.afterLink, row);
  const decision = await reconcileDocument(orgId, identityOfRow(row), {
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
  const plan = draft ? await planOf(orgId, row, options) : null;
  if (draft && !plan) return settleSourceReview(orgId, row, options);

  const result = await writeRow(orgId, row, {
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
  const done = outcomeOf(row, result);
  if (!("reason" in done)) return done;
  return flagRefusal(orgId, row, done, plan);
}

/**
 * Settles a stored purchase row that is UNMATCHED and has no review reason:
 * ignored with its UID sibling, flagged for a person, linked to the expense (or
 * waiting record) it is, or booked as a new expense under its UID's key. The
 * caller holds the organisation's turn; this takes it again (re-entrant).
 * Nothing here submits anything to a tax system.
 */
export function settlePurchase(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  return withOrgLock(orgId, () => settleLocked(orgId, row, options));
}
