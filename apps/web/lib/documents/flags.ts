import type { ConfirmedPayments } from "@/lib/books";
import {
  and,
  eq,
  inArray,
  notExists,
  TransactionRollbackError,
} from "drizzle-orm";
import {
  contacts,
  documentFlags,
  expenseItems,
  expenses,
  inboundDocuments,
  organisations,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  overwriteWithSourceLines,
  type OverwriteContext,
} from "./apply-source";
import { isUuid } from "./ids";
import { closeFlag } from "./close-flag";
import { confirmNoVatWith } from "./confirm-no-vat";
import {
  createExpenseFromSourceRecord,
  openFlagOn,
  type NotDraftableReason,
  type PrepareFromRow,
} from "./draft-source-record";
import { allowsAction, cardFactsOf } from "./card-actions";
import { cardTarget } from "./card-target";
import { isBill, liveBillIds } from "./bill-candidates";
import { tryFillBillVat } from "./bill-fill";
import { mergeSuggestedBills } from "./bill-merge";
import { overwriteBillWithSource } from "./bill-source";
import { linkDocumentToBill, linkDocumentToExpense, type Tx } from "./link";
import { withOrgLock } from "./lock";
import { resolveSuggested } from "./suggest";
import type { AfterLink } from "./missing-vat";

export const FLAG_ACTIONS = [
  "use_source",
  "keep",
  "duplicate",
  "dismiss",
  "not_duplicate",
  "same_document",
  "different",
] as const;

export type FlagAction = (typeof FLAG_ACTIONS)[number];

export type ResolveFlagResult =
  | { kind: "resolved" }
  | { kind: "dismissed" }
  | { kind: "created"; expenseId: string }
  /** "Not a duplicate" found an expense that already holds these values. */
  | { kind: "linked"; expenseId: string }
  | { kind: "not_found" }
  /** "Use myDATA values": the amounts differ from the dialog's. */
  | { kind: "changed" }
  /** "Same document": the payments are not the ones the person confirmed. */
  | { kind: "payments_changed" }
  /** "Use myDATA values" without a user or the dialog's amounts. */
  | { kind: "invalid" }
  | { kind: "unsupported"; reason?: NotDraftableReason };

/**
 * Ignores the unlinked source row once no open flag is left on it, so it
 * leaves the to-do list.
 */
async function ignoreUnlinkedSource(orgId: string, inboundDocumentId: string) {
  await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      buildFailure: null,
      ignoreReason: "flag_dismissed",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        notExists(openFlagOn(db, orgId)),
      ),
    );
}

async function resolveNotDuplicate(
  orgId: string,
  flag: {
    id: string;
    kind: string;
    inboundDocumentId: string | null;
    expenseId: string | null;
  },
  afterLink?: AfterLink,
  prepare?: PrepareFromRow,
): Promise<ResolveFlagResult> {
  if (
    flag.kind !== DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE ||
    !flag.inboundDocumentId
  ) {
    return { kind: "unsupported" };
  }
  const drafted = await createExpenseFromSourceRecord(
    orgId,
    flag.inboundDocumentId,
    {
      closeFlagId: flag.id,
      rejectedExpenseId: flag.expenseId,
      afterLink,
      prepare,
    },
  );
  if (drafted.kind === "created") {
    return { kind: "created", expenseId: drafted.expenseId };
  }
  if (drafted.kind === "exists") {
    return { kind: "linked", expenseId: drafted.expenseId };
  }
  return drafted.kind === "unsupported"
    ? { kind: "unsupported", reason: drafted.reason }
    : { kind: "not_found" };
}

/**
 * Links the record to the card's expense, once, with the amounts left as they
 * are (method `entered`, so no amount lock). One transaction: a second click or
 * a gone expense is `not_found`; a record linked elsewhere meanwhile closes the
 * card without linking. The link locks the expense inside the org, so a file
 * never reaches another organisation's expense.
 */
async function linkRecordToExpense(
  orgId: string,
  flag: { id: string; expenseId: string; inboundDocumentId: string },
  status: string,
  afterLink?: AfterLink,
): Promise<ResolveFlagResult> {
  const [doc] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, flag.inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
  if (!doc) return { kind: "not_found" };
  const link = (await isBill(db, orgId, flag.expenseId))
    ? linkDocumentToBill
    : linkDocumentToExpense;
  const done = await db
    .transaction(async (tx) => {
      // Lock order: the expense or bill, then the record; the card closes last.
      const linked = await link(
        tx,
        orgId,
        doc,
        flag.expenseId,
        INBOUND_DOCUMENT_LINK_METHOD.ENTERED,
      );
      if (!linked) {
        const [now] = await tx
          .select({ status: inboundDocuments.status })
          .from(inboundDocuments)
          .where(
            and(
              eq(inboundDocuments.id, doc.id),
              eq(inboundDocuments.orgId, orgId),
            ),
          );
        // Still waiting: the expense is not ours or is gone, so the card stays.
        if (now?.status === INBOUND_DOCUMENT_STATUS.UNMATCHED) tx.rollback();
        await closeFlag(tx, orgId, flag.id, status);
        return false;
      }
      // Settled elsewhere meanwhile: the link is undone with the rest.
      if (!(await closeFlag(tx, orgId, flag.id, status))) tx.rollback();
      // The provider's hook fills an expense; a bill takes the same lines.
      if (link === linkDocumentToBill) {
        const fill = afterLink?.prepare?.(doc);
        if (fill) {
          await tryFillBillVat(tx, orgId, flag.expenseId, doc, fill);
        }
      } else {
        await afterLink?.(tx, doc, flag.expenseId);
      }
      return true;
    })
    .catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) return false;
      throw err;
    });
  if (!done) return { kind: "not_found" };
  return {
    kind: status === DOCUMENT_FLAG_STATUS.DISMISSED ? "dismissed" : "resolved",
  };
}

/**
 * What the flag's card is about, by the rule the page uses to pick its buttons.
 */
async function loadCard(
  orgId: string,
  flag: typeof documentFlags.$inferSelect,
) {
  const [row] = flag.inboundDocumentId
    ? await db
        .select({
          direction: inboundDocuments.direction,
          matchedExpenseId: inboundDocuments.matchedExpenseId,
          documentId: inboundDocuments.documentId,
        })
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.id, flag.inboundDocumentId),
            eq(inboundDocuments.orgId, orgId),
          ),
        )
    : [];
  // A bill in `document` takes the expense's place on a card.
  const bills = await liveBillIds(
    db,
    orgId,
    [flag.documentId, row?.documentId].filter((id): id is string => !!id),
  );
  const billOf = (id: string | null | undefined) =>
    id && bills.has(id) ? id : null;
  const own = flag.expenseId ?? billOf(flag.documentId);
  const matched = row?.matchedExpenseId ?? billOf(row?.documentId);
  const ids = [flag.expenseId, row?.matchedExpenseId].filter(
    (id): id is string => !!id,
  );
  const present = new Set(
    ids.length
      ? (
          await db
            .select({ id: expenses.id })
            .from(expenses)
            .where(and(eq(expenses.orgId, orgId), inArray(expenses.id, ids)))
        ).map((r) => r.id)
      : [],
  );
  const slot = (expenseId: string | null) => ({
    expenseId,
    invoiceId: null,
    creditNoteId: null,
  });
  // Only an expense decides what a card allows: a document link needs none.
  return {
    direction:
      row?.direction === "sale" ? ("sale" as const) : ("purchase" as const),
    own,
    target: cardTarget(slot(own), slot(matched), {
      expense: (id) => present.has(id) || bills.has(id),
      invoice: () => false,
      creditNote: () => false,
    }),
  };
}

/**
 * The expense and record a "Keep mine" or "It is a duplicate" links, or null
 * when it only closes the card. `several` never links: it names only
 * the first document that fits.
 */
function linkTargetOf(
  flag: typeof documentFlags.$inferSelect,
  expenseId: string | null,
) {
  const reason = (flag.detailJson as { reason?: unknown } | null)?.reason;
  const links =
    flag.kind === DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE ||
    flag.kind === DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH;
  return links && expenseId && flag.inboundDocumentId && reason !== "several"
    ? {
        id: flag.id,
        expenseId,
        inboundDocumentId: flag.inboundDocumentId,
      }
    : null;
}

function cardAllows(
  flag: typeof documentFlags.$inferSelect,
  card: Awaited<ReturnType<typeof loadCard>>,
  action: FlagAction,
): boolean {
  const reason = (flag.detailJson as { reason?: unknown } | null)?.reason;
  try {
    return allowsAction(
      cardFactsOf(
        {
          kind: flag.kind,
          reason: typeof reason === "string" ? reason : null,
          expenseId: card.own,
        },
        { direction: card.direction, target: card.target, canUseSource: true },
      ),
      action,
    );
  } catch {
    return false;
  }
}

/**
 * Closes the flag only, linking nothing. False when it was settled elsewhere.
 */
function closeOnly(
  orgId: string,
  flagId: string,
  status: string,
): Promise<boolean> {
  return db.transaction((tx) => closeFlag(tx, orgId, flagId, status));
}

function statusOf(action: FlagAction) {
  return action === "dismiss" || action === "duplicate"
    ? DOCUMENT_FLAG_STATUS.DISMISSED
    : DOCUMENT_FLAG_STATUS.RESOLVED;
}

/**
 * Only "Keep mine" and "It is a duplicate" link. Null when the card is only closed.
 */
async function linkingAction(
  orgId: string,
  flag: typeof documentFlags.$inferSelect,
  expenseId: string | null,
  action: FlagAction,
  status: string,
  afterLink?: AfterLink,
): Promise<ResolveFlagResult | null> {
  if (action !== "keep" && action !== "duplicate") return null;
  const link = linkTargetOf(flag, expenseId);
  if (link) return linkRecordToExpense(orgId, link, status, afterLink);
  return action === "duplicate" ? { kind: "unsupported" } : null;
}

/** The two answers to a suggested match; "same document" on two bills merges them. */
function decideSuggestion(
  orgId: string,
  flag: typeof documentFlags.$inferSelect,
  action: "same_document" | "different",
  afterLink?: AfterLink,
  userId?: string,
  confirmed?: ConfirmedPayments,
): Promise<ResolveFlagResult> {
  const { documentId, relatedDocumentId } = flag;
  if (action === "same_document" && documentId && relatedDocumentId) {
    const pair = { id: flag.id, documentId, relatedDocumentId };
    return mergeSuggestedBills(db, orgId, pair, afterLink, userId, confirmed);
  }
  return resolveSuggested(orgId, flag, action, afterLink);
}

/** "Use the source values" on the card's bill or expense. */
async function takeSource(
  orgId: string,
  flag: typeof documentFlags.$inferSelect,
  targetId: string | null,
  status: string,
  afterLink?: AfterLink,
  context?: Partial<OverwriteContext>,
): Promise<ResolveFlagResult> {
  const { userId, expected } = context ?? {};
  if (!userId || !expected) return { kind: "invalid" };
  const by = { userId, expected };
  const rowId = flag.inboundDocumentId;
  if (targetId && rowId && (await isBill(db, orgId, targetId))) {
    const card = {
      id: flag.id,
      documentId: targetId,
      inboundDocumentId: rowId,
    };
    return overwriteBillWithSource(db, orgId, card, status, afterLink, by);
  }
  return overwriteWithSourceLines(orgId, flag, status, afterLink, by);
}

/** Who pressed the button and what the card had shown them. */
type CardContext = Partial<OverwriteContext> & {
  /** "Same document": the typed payments the person confirmed. */
  confirmed?: ConfirmedPayments;
};

/**
 * Settles one open flag with the action of a card button, in the organisation's
 * turn (`withOrgLock`): an answer never meets a sync, a mail or a form halfway.
 * An action the card does not allow is `unsupported` and changes nothing.
 */
export async function resolveFlag(
  orgId: string,
  flagId: string,
  action: FlagAction,
  afterLink?: AfterLink,
  /** For `use_source`: who chose it, and the amounts the dialog showed. */
  context?: CardContext,
  prepare?: PrepareFromRow,
): Promise<ResolveFlagResult> {
  if (!FLAG_ACTIONS.includes(action)) return { kind: "unsupported" };
  if (!isUuid(flagId)) return { kind: "not_found" };
  return withOrgLock(orgId, () =>
    resolveLocked(orgId, flagId, action, afterLink, context, prepare),
  );
}

async function resolveLocked(
  orgId: string,
  flagId: string,
  action: FlagAction,
  afterLink?: AfterLink,
  context?: CardContext,
  prepare?: PrepareFromRow,
): Promise<ResolveFlagResult> {
  const [flag] = await db
    .select()
    .from(documentFlags)
    .where(and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId)));
  if (!flag) return { kind: "not_found" };
  if (flag.status !== DOCUMENT_FLAG_STATUS.OPEN) {
    // A second click on a bill's card: the first one did it.
    return flag.documentId && (await isBill(db, orgId, flag.documentId))
      ? { kind: "unsupported", reason: "already_settled" }
      : { kind: "not_found" };
  }
  // The page shows buttons for the target it checked; judge the same one.
  const card = await loadCard(orgId, flag);
  if (flag.expenseId && !card.target.expenseId) flag.expenseId = null;
  if (card.own && !card.target.expenseId) card.own = null;

  if (!cardAllows(flag, card, action)) return { kind: "unsupported" };

  if (action === "same_document" || action === "different") {
    const { userId, confirmed } = context ?? {};
    return decideSuggestion(orgId, flag, action, afterLink, userId, confirmed);
  }
  if (action === "not_duplicate") {
    const rejected = { ...flag, expenseId: card.own };
    return resolveNotDuplicate(orgId, rejected, afterLink, prepare);
  }

  const status = statusOf(action);

  if (action === "use_source") {
    const id = card.target.expenseId;
    return takeSource(orgId, flag, id, status, afterLink, context);
  }

  const linked = await linkingAction(
    orgId,
    flag,
    card.target.expenseId,
    action,
    status,
    afterLink,
  );
  if (linked) return linked;

  if (!(await closeOnly(orgId, flag.id, status))) {
    return { kind: "not_found" };
  }
  if (flag.inboundDocumentId) {
    await ignoreUnlinkedSource(orgId, flag.inboundDocumentId);
  }
  return { kind: action === "dismiss" ? "dismissed" : "resolved" };
}

/** Records that a zero-VAT expense or bill is correct. */
export const confirmNoVat = (orgId: string, expenseId: string) =>
  confirmNoVatWith(db, orgId, expenseId);
