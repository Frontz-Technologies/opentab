import {
  and,
  eq,
  inArray,
  notExists,
  TransactionRollbackError,
} from "drizzle-orm";
import {
  contacts,
  creditNotes,
  documentFlags,
  expenseItems,
  expenses,
  inboundDocuments,
  invoices,
  organisations,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { lockExpense } from "@/lib/expenses";
import {
  overwriteWithSourceLines,
  type OverwriteContext,
} from "./apply-source";
import { isUuid } from "./ids";
import { closeFlag } from "./close-flag";
import { openFlagId } from "./open-flag";
import {
  createExpenseFromSourceRecord,
  openFlagOn,
  type NotDraftableReason,
  type PrepareFromRow,
} from "./draft-source-record";
import { allowsAction, cardFactsOf } from "./card-actions";
import { cardTarget, matchedTargetOf, type CardTarget } from "./card-target";
import { linkDocumentToExpense, type Tx } from "./link";
import { resolveSuggested } from "./suggest";
import type { Difference, FlagReason } from "./reconcile-types";
import type { AfterLink } from "./missing-vat";
import { missingVatCondition } from "./missing-vat-condition";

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
  /** "Not a duplicate" found an expense that already holds these values and linked to it. */
  | { kind: "linked"; expenseId: string }
  | { kind: "not_found" }
  /** "Use myDATA values": the amounts differ from what the dialog showed. */
  | { kind: "changed" }
  /** "Use myDATA values" without the user or the amounts the dialog showed. */
  | { kind: "invalid" }
  | { kind: "unsupported"; reason?: NotDraftableReason };

/**
 * Marking the card as done settles the source row too, so it does not linger
 * as an unprocessed record. The row is only ignored once its last open flag
 * is settled.
 */
async function ignoreUnlinkedSource(orgId: string, inboundDocumentId: string) {
  await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "flag_dismissed",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        notExists(openFlagOn(orgId)),
      ),
    );
}

/** "Not a duplicate": drafts the received record as its own expense. */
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
 * "It is a duplicate" and "Keep mine" mean the record belongs to the expense
 * the card is about, whatever its source: the record is linked to it and its file
 * attached, once, with the amounts left as they are (method `entered`, so no
 * amount lock). `afterLink` then fills what the expense lacks. One
 * transaction: a second click, a second tab or an expense that is gone changes
 * nothing and is `not_found`. A record linked elsewhere meanwhile can never
 * link, so its card closes and nothing is linked. The link takes the expense
 * lock inside the org, so a file never reaches another organisation's expense.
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
  const done = await db
    .transaction(async (tx) => {
      // The link locks the expense, then the record; the card closes last.
      const linked = await linkDocumentToExpense(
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
      await afterLink?.(tx, doc, flag.expenseId);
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
 * What the flag's card is about, by the same rule the page uses to pick its
 * buttons (`cardTarget`), over the documents that are in the org.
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
          matchedInvoiceId: inboundDocuments.matchedInvoiceId,
          matchedCreditNoteId: inboundDocuments.matchedCreditNoteId,
        })
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.id, flag.inboundDocumentId),
            eq(inboundDocuments.orgId, orgId),
          ),
        )
    : [];
  const matched = matchedTargetOf(row);
  const idsOf = (pick: (t: CardTarget) => string | null) =>
    [pick(flag), pick(matched)].filter((id): id is string => id !== null);
  const present = async (
    table: typeof expenses | typeof invoices | typeof creditNotes,
    ids: string[],
  ) =>
    new Set(
      ids.length
        ? (
            await db
              .select({ id: table.id })
              .from(table)
              .where(and(eq(table.orgId, orgId), inArray(table.id, ids)))
          ).map((r) => r.id)
        : [],
    );
  const [e, i, c] = await Promise.all([
    present(
      expenses,
      idsOf((t) => t.expenseId),
    ),
    present(
      invoices,
      idsOf((t) => t.invoiceId),
    ),
    present(
      creditNotes,
      idsOf((t) => t.creditNoteId),
    ),
  ]);
  return {
    direction:
      row?.direction === "sale" ? ("sale" as const) : ("purchase" as const),
    target: cardTarget(flag, matched, {
      expense: (id) => e.has(id),
      invoice: (id) => i.has(id),
      creditNote: (id) => c.has(id),
    }),
  };
}

/**
 * The expense and record a "Keep mine" or "It is a duplicate" on this flag
 * links, or null when it only closes the card. `several` names only the first
 * of the documents that fit, so it never links.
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

/** Whether the one button table lets this action run on the flag's card. */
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
          expenseId: flag.expenseId,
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
 * Closes the flag and, for a tax office record, lets `afterLink` fill in what
 * the expense lacks, in one transaction under the expense lock. False when the
 * flag was settled elsewhere meanwhile.
 */
async function closeAndFill(
  orgId: string,
  flag: {
    id: string;
    expenseId: string | null;
    inboundDocumentId: string | null;
  },
  status: string,
  afterLink?: AfterLink,
): Promise<boolean> {
  const [doc] =
    afterLink && flag.expenseId && flag.inboundDocumentId
      ? await db
          .select()
          .from(inboundDocuments)
          .where(
            and(
              eq(inboundDocuments.id, flag.inboundDocumentId),
              eq(inboundDocuments.orgId, orgId),
            ),
          )
      : [];
  return db.transaction(async (tx) => {
    // The expense lock first, as everywhere; the card closes last.
    if (doc && flag.expenseId) await lockExpense(tx, orgId, flag.expenseId);
    if (!(await closeFlag(tx, orgId, flag.id, status))) return false;
    if (doc && flag.expenseId) await afterLink?.(tx, doc, flag.expenseId);
    return true;
  });
}

/** "Mark as done" and "It is a duplicate" dismiss the card; the other buttons resolve it. */
function statusOf(action: FlagAction) {
  return action === "dismiss" || action === "duplicate"
    ? DOCUMENT_FLAG_STATUS.DISMISSED
    : DOCUMENT_FLAG_STATUS.RESOLVED;
}

/**
 * Only "Keep mine" and "It is a duplicate" link, so a button never links by
 * accident; "Mark as done" never does. Null when the card is only closed.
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

/**
 * Settles one open flag with the action a button of its card runs. Any action
 * `cardButtons` does not allow for the card is `unsupported` and changes
 * nothing, and so is a review flag with no reason.
 * - `use_source` ("Use myDATA values", `amount_mismatch`): replaces the
 *   expense's lines with the record's and links the row with method `manual`
 *   (see `overwriteWithSourceLines`); `unsupported` when
 *   `prepareSourceOverwrite` refuses, `changed` when the amounts differ from
 *   the dialog's, `invalid` without a user or those amounts.
 * - `keep` ("Keep mine") and `duplicate` ("It is a duplicate"): link the record to the card's expense, values untouched.
 * - `not_duplicate` ("Not a duplicate"): books the record as its own expense
 *   and closes the flag; `unsupported` (flag stays open) when it cannot be
 *   booked; `linked` when an expense of the same UID or MARK already holds it.
 * - `dismiss` ("Mark as done"): closes the flag and ignores an unlinked record
 *   once no other open flag points at it.
 * Scoped to `orgId`; a flagId that is not a UUID is `not_found`.
 */
export async function resolveFlag(
  orgId: string,
  flagId: string,
  action: FlagAction,
  afterLink?: AfterLink,
  /** For `use_source`: who chose it, and the amounts the dialog showed. */
  context?: Partial<OverwriteContext>,
  prepare?: PrepareFromRow,
): Promise<ResolveFlagResult> {
  if (!FLAG_ACTIONS.includes(action)) return { kind: "unsupported" };
  if (!isUuid(flagId)) return { kind: "not_found" };

  const [flag] = await db
    .select()
    .from(documentFlags)
    .where(and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId)));
  if (!flag || flag.status !== DOCUMENT_FLAG_STATUS.OPEN) {
    return { kind: "not_found" };
  }
  // The page shows buttons for the target it checked; judge the same one.
  const card = await loadCard(orgId, flag);
  if (flag.expenseId && !card.target.expenseId) flag.expenseId = null;

  if (!cardAllows(flag, card, action)) return { kind: "unsupported" };

  if (action === "same_document" || action === "different") {
    return resolveSuggested(orgId, flag, action, afterLink);
  }
  if (action === "not_duplicate")
    return resolveNotDuplicate(orgId, flag, afterLink, prepare);

  const status = statusOf(action);

  if (action === "use_source") {
    const { userId, expected } = context ?? {};
    if (!userId || !expected) return { kind: "invalid" };
    return overwriteWithSourceLines(orgId, flag, status, afterLink, {
      userId,
      expected,
    });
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

  if (!(await closeAndFill(orgId, flag, status, afterLink))) {
    return { kind: "not_found" };
  }
  if (flag.inboundDocumentId) {
    await ignoreUnlinkedSource(orgId, flag.inboundDocumentId);
  }
  return { kind: action === "dismiss" ? "dismissed" : "resolved" };
}

export type ConfirmNoVatResult =
  { kind: "confirmed" } | { kind: "not_found" } | { kind: "unsupported" };

/**
 * The one place that raises `amount_mismatch`, in the caller's transaction: a
 * flag of this kind for the same source row is never raised twice, open or
 * handled. Returns the flag's id and whether it is new. `closeFlagId` is the
 * flag this one supersedes, and is closed only when the returned flag is open.
 */
export async function raiseAmountMismatch(
  tx: Tx,
  orgId: string,
  target: {
    expenseId: string | null;
    invoiceId?: string | null;
    inboundDocumentId: string;
    documentAmount: string;
    canonicalAmount: string | null;
    documentVat?: string | null;
    canonicalVat?: string | null;
    differences?: Difference[];
    /** Why the card was raised (a decision reason, or the write that raised it). */
    reason: FlagReason;
    closeFlagId?: string;
  },
): Promise<{ id: string; created: boolean }> {
  const [existing] = await tx
    .select({ id: documentFlags.id, status: documentFlags.status })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, target.inboundDocumentId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
      ),
    )
    .limit(1)
    .for("update");
  const [inserted] = existing
    ? []
    : await tx
        .insert(documentFlags)
        .values({
          orgId,
          kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
          expenseId: target.expenseId,
          invoiceId: target.invoiceId ?? null,
          inboundDocumentId: target.inboundDocumentId,
          detailJson: {
            documentAmount: target.documentAmount,
            canonicalAmount: target.canonicalAmount,
            documentVat: target.documentVat ?? null,
            canonicalVat: target.canonicalVat ?? null,
            ...(target.differences && { differences: target.differences }),
            reason: target.reason,
          },
        })
        .onConflictDoNothing()
        .returning({ id: documentFlags.id });
  const id =
    inserted?.id ??
    existing?.id ??
    (await openFlagId(
      tx,
      orgId,
      target.inboundDocumentId,
      DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
    ));
  // The caller's rollback undid the close of the flag the user settled, so the
  // row keeps exactly one open card; a handled flag leaves the named one open.
  const open = inserted || existing?.status === DOCUMENT_FLAG_STATUS.OPEN;
  if (target.closeFlagId && id !== target.closeFlagId && open) {
    await closeFlag(
      tx,
      orgId,
      target.closeFlagId,
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
  }
  return { id, created: Boolean(inserted) };
}

/**
 * Records that a zero-VAT expense is correct, so it never shows up as
 * `expense_missing_vat` again. Idempotent, also for parallel calls: the
 * expense row is locked while the flag is checked and added. Only an expense
 * that matches `missingVatCondition` (an earlier confirmation included) can be
 * confirmed; any other is `unsupported` and gets no flag.
 * `not_found` when the expense is not in the org.
 */
export async function confirmNoVat(
  orgId: string,
  expenseId: string,
): Promise<ConfirmNoVatResult> {
  if (!isUuid(expenseId)) return { kind: "not_found" };
  return db.transaction(async (tx) => {
    const [expense] = await tx
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)))
      .for("update");
    if (!expense) return { kind: "not_found" };

    const [missing] = await tx
      .select({ id: expenses.id })
      .from(expenses)
      .where(
        and(
          eq(expenses.id, expenseId),
          eq(expenses.orgId, orgId),
          missingVatCondition(orgId, { includeConfirmed: true }),
        ),
      );
    if (!missing) return { kind: "unsupported" };

    const [existing] = await tx
      .select({ id: documentFlags.id })
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.expenseId, expenseId),
          eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
        ),
      );
    if (!existing) {
      await tx.insert(documentFlags).values({
        orgId,
        kind: DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED,
        expenseId,
        status: DOCUMENT_FLAG_STATUS.RESOLVED,
      });
    }
    return { kind: "confirmed" };
  });
}
