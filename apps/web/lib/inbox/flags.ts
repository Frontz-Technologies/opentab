import type { ConfirmedPayments, Kind } from "@/lib/books";
import { and, eq, notExists, TransactionRollbackError } from "drizzle-orm";
import {
  documentFlags,
  documents,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  type DocumentFlagStatus,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { isUuid } from "./ids";
import { closeFlag } from "./close-flag";
import {
  createBillFromRecord,
  openFlagOn,
  planBillFromRecord,
  type NotDraftableReason,
  type PrepareFromRow,
} from "./draft-source-record";
import { allowsAction, cardFactsOf } from "./card-actions";
import { cardTarget } from "./card-target";
import { liveBillIds } from "./bill-candidates";
import { tryFillBillVat } from "./bill-fill";
import { mergeSuggestedBills } from "./bill-merge";
import { overwriteBillWithSource, type OverwriteContext } from "./bill-source";
import { linkDocumentToBill } from "./link";
import { takeOrgTurn } from "./lock";
import type { RecordPlan } from "./record-plan";
import { dismissSuggestion } from "./suggest";
import type { AfterLink } from "./missing-vat";
import { inOrg } from "@/lib/tenancy";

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
  | { kind: "created"; documentId: string }
  /** "Not a duplicate" found an expense that already holds these values. */
  | { kind: "linked"; documentId: string }
  | { kind: "not_found" }
  /** "Use myDATA values": the amounts differ from the dialog's. */
  | { kind: "changed" }
  /** "Same document": the payments are not the ones the person confirmed. */
  | { kind: "payments_changed" }
  | { kind: "unsupported"; reason?: NotDraftableReason };

/**
 * Ignores the unlinked source row once no open flag is left on it, so it
 * leaves the to-do list.
 */
async function ignoreUnlinkedSource(
  db: Db,
  orgId: string,
  inboxItemId: string,
) {
  await db
    .update(inboxItems)
    .set({
      status: INBOX_ITEM_STATUS.IGNORED,
      buildFailure: null,
      ignoreReason: "flag_dismissed",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboxItems.id, inboxItemId),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
        notExists(openFlagOn(db, orgId)),
      ),
    );
}

async function resolveNotDuplicate(
  db: Db,
  orgId: string,
  flag: {
    id: string;
    kind: string;
    inboxItemId: string | null;
    expenseId: string | null;
  },
  afterLink?: AfterLink,
  plan?: RecordPlan | null,
): Promise<ResolveFlagResult> {
  if (
    flag.kind !== DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE ||
    !flag.inboxItemId
  ) {
    return { kind: "unsupported" };
  }
  const drafted = await createBillFromRecord(db, orgId, flag.inboxItemId, {
    closeFlagId: flag.id,
    rejectedDocumentId: flag.expenseId,
    afterLink,
    plan,
  });
  if (drafted.kind === "changed") return drafted;
  if (drafted.kind === "created") {
    return { kind: "created", documentId: drafted.documentId };
  }
  if (drafted.kind === "exists") {
    return { kind: "linked", documentId: drafted.documentId };
  }
  return drafted.kind === "unsupported"
    ? { kind: "unsupported", reason: drafted.reason }
    : { kind: "not_found" };
}

/**
 * Links the record to the card's bill, once, with the amounts left as they
 * are (method `entered`, so no amount lock). One transaction: a second click or
 * a gone expense is `not_found`; a record linked elsewhere meanwhile closes the
 * card without linking (`changed`). The link locks the expense inside the org, so a file
 * never reaches another organisation's expense.
 */
async function linkRecordToExpense(
  db: Db,
  orgId: string,
  flag: { id: string; expenseId: string; inboxItemId: string },
  status: DocumentFlagStatus,
  afterLink?: AfterLink,
): Promise<ResolveFlagResult> {
  const [doc] = await db
    .select()
    .from(inboxItems)
    .where(
      and(eq(inboxItems.id, flag.inboxItemId), eq(inboxItems.orgId, orgId)),
    );
  if (!doc) return { kind: "not_found" };
  const done = await db
    .transaction(async (tx): Promise<"linked" | "closed"> => {
      // Lock order: the bill, then the record; the card closes last.
      const linked = await linkDocumentToBill(
        tx,
        orgId,
        doc,
        flag.expenseId,
        INBOX_ITEM_LINK_METHOD.ENTERED,
      );
      if (!linked) {
        const [now] = await tx
          .select({ status: inboxItems.status })
          .from(inboxItems)
          .where(and(eq(inboxItems.id, doc.id), eq(inboxItems.orgId, orgId)));
        // Still waiting: the expense is not ours or is gone, so the card stays.
        if (now?.status === INBOX_ITEM_STATUS.UNMATCHED) tx.rollback();
        await closeFlag(tx, orgId, flag.id, status);
        return "closed";
      }
      // Settled elsewhere meanwhile: the link is undone with the rest.
      if (!(await closeFlag(tx, orgId, flag.id, status))) tx.rollback();
      const fill = afterLink?.prepare(doc);
      if (fill) await tryFillBillVat(tx, orgId, flag.expenseId, doc, fill);
      return "linked";
    })
    .catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) return null;
      throw err;
    });
  if (!done) return { kind: "not_found" };
  if (done === "closed") return { kind: "changed" };
  return {
    kind: status === DOCUMENT_FLAG_STATUS.DISMISSED ? "dismissed" : "resolved",
  };
}

/**
 * What the flag's card is about, by the rule the page uses to pick its buttons.
 */
async function loadCard(
  db: Db,
  orgId: string,
  flag: typeof documentFlags.$inferSelect,
) {
  const [row] = flag.inboxItemId
    ? await db
        .select({
          direction: inboxItems.direction,
          documentId: inboxItems.documentId,
        })
        .from(inboxItems)
        .where(
          and(eq(inboxItems.id, flag.inboxItemId), eq(inboxItems.orgId, orgId)),
        )
    : [];
  // A bill takes the expense's place on a card.
  const bills = await liveBillIds(
    db,
    orgId,
    [flag.documentId, row?.documentId].filter((id): id is string => !!id),
  );
  const billOf = (id: string | null | undefined) =>
    id && bills.has(id) ? id : null;
  const own = billOf(flag.documentId);
  const matched = billOf(row?.documentId);
  const slot = (expenseId: string | null) => ({
    expenseId,
    invoiceId: null,
    creditNoteId: null,
  });
  // Only an expense decides what a card allows: a sale link needs none.
  return {
    direction:
      row?.direction === "sale" ? ("sale" as const) : ("purchase" as const),
    own,
    target: cardTarget(slot(own), slot(matched), {
      expense: (id) => bills.has(id),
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
  return links && expenseId && flag.inboxItemId && reason !== "several"
    ? {
        id: flag.id,
        expenseId,
        inboxItemId: flag.inboxItemId,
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
  db: Db,
  orgId: string,
  flagId: string,
  status: DocumentFlagStatus,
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
  db: Db,
  orgId: string,
  flag: typeof documentFlags.$inferSelect,
  expenseId: string | null,
  action: FlagAction,
  status: DocumentFlagStatus,
  afterLink?: AfterLink,
): Promise<ResolveFlagResult | null> {
  if (action !== "keep" && action !== "duplicate") return null;
  const link = linkTargetOf(flag, expenseId);
  if (link) return linkRecordToExpense(db, orgId, link, status, afterLink);
  return action === "duplicate" ? { kind: "unsupported" } : null;
}

/** The two answers to a suggested match; "same document" on two bills merges them. */
function decideSuggestion(
  db: Db,
  orgId: string,
  flag: typeof documentFlags.$inferSelect,
  action: "same_document" | "different",
  afterLink?: AfterLink,
  userId?: string,
  confirmed?: ConfirmedPayments,
): Promise<ResolveFlagResult> {
  if (action === "different") return dismissSuggestion(db, orgId, flag.id);
  const { documentId, relatedDocumentId } = flag;
  if (!documentId || !relatedDocumentId) {
    return Promise.resolve({ kind: "not_found" });
  }
  const pair = { id: flag.id, documentId, relatedDocumentId };
  return mergeSuggestedBills(db, orgId, pair, afterLink, userId, confirmed);
}

/** "Use the source values" on the card's bill. */
async function takeSource(
  db: Db,
  orgId: string,
  flag: typeof documentFlags.$inferSelect,
  targetId: string | null,
  status: DocumentFlagStatus,
  afterLink?: AfterLink,
  context?: Partial<OverwriteContext>,
): Promise<ResolveFlagResult> {
  const { userId, expected } = context ?? {};
  if (!userId || !expected) return { kind: "unsupported" };
  const by = { userId, expected };
  const rowId = flag.inboxItemId;
  if (flag.kind !== DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH || !targetId || !rowId) {
    return { kind: "unsupported" };
  }
  const card = { id: flag.id, documentId: targetId, inboxItemId: rowId };
  return overwriteBillWithSource(db, orgId, card, status, afterLink, by);
}

/** The card's record, and the document a settled answer leaves it on. */
export type CardSubject = {
  inboxItemId?: string;
  documentId?: string;
  documentKind?: Kind;
};

/** Who pressed the button, what the card had shown them, and what was planned. */
export type CardContext = Partial<OverwriteContext> & {
  /** "Same document": the typed payments the person confirmed. */
  confirmed?: ConfirmedPayments;
  afterLink?: AfterLink;
  /** For `not_duplicate`: made by `planFlagBill`. */
  plan?: RecordPlan | null;
  /** Told what the answer was about, read in the turn. */
  settled?: (subject: CardSubject) => void;
};

/** The plan of the bill "Not a duplicate" would make of the flag's record. */
export async function planFlagBill(
  orgId: string,
  flagId: string,
  prepare: PrepareFromRow,
): Promise<RecordPlan | null> {
  if (!isUuid(flagId)) return null;
  const [flag] = await inOrg({ orgId }, (db) =>
    db
      .select({ inboxItemId: documentFlags.inboxItemId })
      .from(documentFlags)
      .where(and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId))),
  );
  return flag?.inboxItemId
    ? planBillFromRecord(orgId, flag.inboxItemId, prepare)
    : null;
}

/** The results that mean the card was answered. */
const ANSWERED = ["resolved", "dismissed", "created", "linked"];

/**
 * Settles one open flag with the action of a card button, in the caller's
 * transaction and the organisation's turn: an answer never meets a sync, a
 * mail or a form halfway. An action the card does not allow is `unsupported`
 * and changes nothing.
 */
export async function resolveFlag(
  tx: Db,
  orgId: string,
  flagId: string,
  action: FlagAction,
  context: CardContext = {},
): Promise<ResolveFlagResult> {
  if (!FLAG_ACTIONS.includes(action)) return { kind: "unsupported" };
  if (!isUuid(flagId)) return { kind: "not_found" };
  await takeOrgTurn(tx, orgId);
  const [card] = await tx
    .select()
    .from(documentFlags)
    .where(and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId)));
  const result = await resolveLocked(tx, orgId, flagId, action, context);
  // A person answered: no later run settles the row behind the answer.
  if (card?.inboxItemId && ANSWERED.includes(result.kind)) {
    await tx
      .update(inboxItems)
      .set({ toBeSettled: false })
      .where(
        and(eq(inboxItems.id, card.inboxItemId), eq(inboxItems.orgId, orgId)),
      );
  }
  if (card && context.settled) {
    context.settled(await subjectOf(tx, orgId, card, action, result));
  }
  return result;
}

async function subjectOf(
  db: Db,
  orgId: string,
  card: typeof documentFlags.$inferSelect,
  action: FlagAction,
  result: ResolveFlagResult,
): Promise<CardSubject> {
  const inboxItemId = card.inboxItemId ?? undefined;
  const { kind } = result;
  if (!ANSWERED.includes(kind)) {
    return { inboxItemId };
  }
  const [item] = inboxItemId
    ? await db
        .select({ documentId: inboxItems.documentId })
        .from(inboxItems)
        .where(and(eq(inboxItems.id, inboxItemId), eq(inboxItems.orgId, orgId)))
    : [];
  // "Same document" voids the card's own bill: the related one stays.
  const documentId =
    "documentId" in result
      ? result.documentId
      : action === "same_document"
        ? card.relatedDocumentId
        : action === "different"
          ? card.documentId
          : // "Mark as done" changes no document the record does not have.
            action === "dismiss"
            ? item?.documentId
            : (item?.documentId ?? card.documentId);
  if (!documentId) return { inboxItemId };
  const [doc] = await db
    .select({ documentKind: documents.kind })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.orgId, orgId)));
  return doc
    ? { inboxItemId, documentId, documentKind: doc.documentKind as Kind }
    : { inboxItemId };
}

async function resolveLocked(
  db: Db,
  orgId: string,
  flagId: string,
  action: FlagAction,
  context: CardContext,
): Promise<ResolveFlagResult> {
  const { afterLink, plan } = context;
  const [flag] = await db
    .select()
    .from(documentFlags)
    .where(and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId)));
  if (!flag) return { kind: "not_found" };
  // A second click on a card: the first one did it.
  if (flag.status !== DOCUMENT_FLAG_STATUS.OPEN) {
    return { kind: "unsupported", reason: "already_settled" };
  }
  // The page shows buttons for the target it checked; judge the same one.
  const card = await loadCard(db, orgId, flag);
  if (card.own && !card.target.expenseId) card.own = null;

  if (!cardAllows(flag, card, action)) return { kind: "unsupported" };

  if (action === "same_document" || action === "different") {
    const { userId, confirmed } = context;
    return decideSuggestion(
      db,
      orgId,
      flag,
      action,
      afterLink,
      userId,
      confirmed,
    );
  }
  if (action === "not_duplicate") {
    const rejected = { ...flag, expenseId: card.own };
    return resolveNotDuplicate(db, orgId, rejected, afterLink, plan);
  }

  const status = statusOf(action);

  if (action === "use_source") {
    const id = card.target.expenseId;
    return takeSource(db, orgId, flag, id, status, afterLink, context);
  }

  const linked = await linkingAction(
    db,
    orgId,
    flag,
    card.target.expenseId,
    action,
    status,
    afterLink,
  );
  if (linked) return linked;

  if (!(await closeOnly(db, orgId, flag.id, status))) {
    return { kind: "not_found" };
  }
  if (flag.inboxItemId) {
    await ignoreUnlinkedSource(db, orgId, flag.inboxItemId);
  }
  return { kind: action === "dismiss" ? "dismissed" : "resolved" };
}
