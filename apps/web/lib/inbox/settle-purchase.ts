import {
  DOCUMENT_FLAG_KIND,
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_SOURCE,
  inboxItems,
  type InboxItem,
} from "@opentab/db/schema";
import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import {
  InvalidContentError,
  PeriodClosedError,
  orgCurrencyOf,
} from "@/lib/books";
import { isSupportedCurrency } from "@/lib/currency";
import { companyToday } from "./company-day";
import {
  billAtRate,
  billHeldBy,
  prepareBillFromRecord,
  type BillPlan,
} from "./bill-draft";
import { writeRow, type WriteResult, type WriteRequest } from "./apply";
import { createFlag } from "./create-flag";
import { draftKeyFor, plannedTotals, type DraftPlan } from "./draft-expense";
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
import { prepareSlot } from "./missing-vat";
import { isReceivedCreditNoteRow } from "./purchase";
import { reconcileDocument } from "./reconcile";
import { candidatesOf, type FlagCandidate } from "./create-flag";
import type {
  Decision,
  Difference,
  ReviewReason,
  Target,
} from "./reconcile-types";
import { raiseSourceReview } from "./source-review";
import type { Pricing } from "./settle";
import { sourceBillPlan } from "./source-bill";
import type { IngestOutcome } from "./types";

type Review = Extract<Decision, { kind: "review" }>;
type ExpenseTarget = { type: "expense"; id: string };

const firstExpense = (targets: Target[]): ExpenseTarget | null => {
  const found = targets.find((t) => t.type === "expense");
  if (found?.type !== "expense") return null;
  return { type: "expense", id: found.id };
};

/**
 * Review card for a purchase decision; null when it names no expense. Records
 * with a review reason never reach this; reviewInScope takes them.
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

/** The bill a decision points at, if any; a review record only names it. */
const candidateTarget = (decision: Decision): ExpenseTarget | null =>
  firstExpense(
    decision.kind === "link"
      ? [decision.target]
      : decision.kind === "review"
        ? decision.candidates
        : [],
  );

/**
 * A record with a review reason is never matched, linked or drafted: it gets
 * its own card, naming the user's matching expense, and a person decides.
 */
export async function reviewInScope(
  db: Db,
  orgId: string,
  row: InboxItem,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const candidate =
    row.direction === INBOX_ITEM_DIRECTION.PURCHASE
      ? candidateTarget(await reconcileDocument(db, orgId, identityOfRow(row)))
      : null;
  // Cancelled before it was first seen: nothing for a person to decide.
  if (!candidate && options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(db, orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboxItemId: row.id };
  }
  const flagId = await raiseSourceReview(db, orgId, row, candidate);
  return { kind: "flagged", inboxItemId: row.id, flagIds: [flagId] };
}

const flagged = (row: InboxItem, flagId: string): IngestOutcome => ({
  kind: "flagged",
  inboxItemId: row.id,
  flagIds: [flagId],
});

const docOf = (row: InboxItem) => ({
  id: row.id,
  amount: row.amount ?? "0",
  bookedVat: row.bookedVat,
});

/** The card of a decision that needs a person, or null when it names no expense. */
async function flagDecision(
  db: Db,
  orgId: string,
  row: InboxItem,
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
function choiceOf(decision: Decision): Choice {
  return decision.kind === "link"
    ? { kind: "link", target: decision.target }
    : { kind: "new" };
}

const needsDraft = (choice: Choice) =>
  choice.kind === "new" || choice.target.type === "source";

/** The bill plan of a stored row as its own fields state it. */
export async function prepareBillOfRow(
  row: InboxItem,
  /** False when the caller names the supplier itself. */
  lookUpSupplier = true,
): Promise<{ bill: BillPlan }> {
  const { record, base } = await inOrg({ orgId: row.orgId }, async (db) => ({
    record: {
      ...row,
      issueDate: row.issueDate ?? (await companyToday(db, row.orgId)),
    },
    base: await orgCurrencyOf(db, row.orgId),
  }));
  const plan = await prepareBillFromRecord(
    row.orgId,
    record,
    base,
    lookUpSupplier,
  );
  return { bill: { ...plan, paid: fileProofOf(row) } };
}

/** What pays a mailed file's new bill by itself: the proof approved when it was read. */
function fileProofOf(row: InboxItem): BillPlan["paid"] {
  if (row.source !== INBOX_ITEM_SOURCE.MAILBOX) return null;
  const proof = savedPaidProof(row.rawPayloadJson);
  return proof ? { origin: "file", proof } : null;
}

/** A card for a write the books refused: against the expense it names, or on the row alone. */
async function flagRefusal(
  db: Db,
  orgId: string,
  row: InboxItem,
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
  const raised = await raiseAmountMismatch(db, orgId, {
    documentId: null,
    inboxItemId: row.id,
    documentAmount: row.amount ?? "0",
    canonicalAmount: plan ? plannedTotals(plan).total : null,
    documentVat: row.bookedVat,
    canonicalVat: plan ? plannedTotals(plan).taxAmount : null,
    reason: "draft_vat_differs",
  });
  return flagged(row, raised.id);
}

function outcomeOf(
  row: InboxItem,
  result: WriteResult,
): IngestOutcome | Review | null {
  if (result.kind === "created" && !result.replayed) {
    return { kind: "created", inboxItemId: row.id, expenseId: result.id };
  }
  if (result.kind === "linked" || result.kind === "created") {
    return { kind: "linked", inboxItemId: row.id, expenseId: result.id };
  }
  return result.kind === "review" ? result.decision : null;
}

/** The provider's plan when it has one for the record, else one line as stated; null for a person. */
async function planOf(
  db: Db,
  orgId: string,
  row: InboxItem,
  { date, base, rate }: Pricing & { rate: { rate: string | null } },
  options: IngestOptions,
): Promise<DraftPlan | null> {
  const billOf = (issueDate: string, lookUpSupplier: boolean) =>
    billAtRate(
      db,
      orgId,
      { ...row, issueDate },
      { base, rate: rate.rate },
      lookUpSupplier,
    );
  if (!options.prepare) {
    return { bill: { ...(await billOf(date, true)), paid: fileProofOf(row) } };
  }
  const read = await options.prepare(row);
  if (!read) return null;
  const bill = await billOf(row.issueDate ?? read.issueDate, false);
  return sourceBillPlan(row, read, { ...bill, paid: fileProofOf(row) });
}

/** Settles a purchase row with no review reason; null while it stays to be settled. */
export async function settlePurchaseIn(
  db: Db,
  orgId: string,
  row: InboxItem,
  pricing: Pricing,
  options: IngestOptions,
): Promise<IngestOutcome | null> {
  if (await hasIgnoredSibling(db, orgId, row)) {
    await ignoreStillUnmatched(db, orgId, row.id, SAME_UID_AS_IGNORED);
    return { kind: "ignored", inboxItemId: row.id };
  }
  // A person voided the bill of this document: a new copy stays refused.
  if ((await billHeldBy(db, orgId, draftKeyFor(row)))?.gone) {
    await ignoreStillUnmatched(db, orgId, row.id, "user_deleted");
    return { kind: "ignored", inboxItemId: row.id };
  }
  const { fill, slot } = prepareSlot(options.afterLink, row);
  const decision = await reconcileDocument(db, orgId, identityOfRow(row), {
    fillProposal: fill ?? undefined,
  });
  const card = await flagDecision(db, orgId, row, decision);
  if (card) return card;

  // A review that names only waiting records books this one as new.
  const choice = choiceOf(decision);
  let plan: DraftPlan | null = null;
  if (needsDraft(choice)) {
    if (options.ignoreIfUnmatched) {
      await ignoreStillUnmatched(db, orgId, row.id, options.ignoreIfUnmatched);
      return { kind: "ignored", inboxItemId: row.id };
    }
    if (row.manualOnly || (isReceivedCreditNoteRow(row) && !options.prepare)) {
      return { kind: "unmatched", inboxItemId: row.id };
    }
    const { rate } = pricing;
    // A currency with no rate ever is decided; a rate not there yet is not.
    if (!rate) {
      return isSupportedCurrency(row.currency ?? pricing.base)
        ? null
        : { kind: "unmatched", inboxItemId: row.id };
    }
    plan = await planOf(db, orgId, row, { ...pricing, rate }, options);
    if (!plan) return reviewInScope(db, orgId, row, options);
  }

  const written = writeRow(db, orgId, row, {
    choice,
    method:
      decision.kind === "link"
        ? methodOfVia(decision.via)
        : INBOX_ITEM_LINK_METHOD.NEW,
    plan,
    claim: {},
    afterLink: slot,
    key: draftKeyFor(row),
    suggestion: decision.kind === "new" ? decision.suggestion : undefined,
  });
  const result = await written.catch((e: unknown) => keptInInbox(db, e, row));
  if (!result) return null;
  const outcome = outcomeOf(row, result);
  if (!outcome) return null;
  if (!("reason" in outcome)) return outcome;
  return flagRefusal(db, orgId, row, outcome, plan);
}

/**
 * A bill the books refuse stays in the inbox, and the row says why: dated in a
 * closed period, unpaid and naming nobody to owe, or finer than its currency.
 */
async function keptInInbox(
  db: Db,
  error: unknown,
  row: InboxItem,
): Promise<null> {
  const buildFailure =
    error instanceof PeriodClosedError
      ? "period_closed"
      : error instanceof InvalidContentError &&
          (error.code === "supplier_required" ||
            error.code === "too_many_decimals")
        ? error.code
        : null;
  if (!buildFailure) throw error;
  await db
    .update(inboxItems)
    .set({ buildFailure, updatedAt: new Date() })
    .where(and(eq(inboxItems.id, row.id), eq(inboxItems.orgId, row.orgId)));
  return null;
}
