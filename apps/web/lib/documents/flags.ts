import { and, eq, notExists, TransactionRollbackError } from "drizzle-orm";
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
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type Expense,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { applySourceTotal } from "./apply-source";
import { bookedVatAgrees } from "./booked-vat";
import { prepareSourceOverwrite } from "./source-overwrite";
import { isUuid } from "./ids";
import { closeFlag } from "./close-flag";
import { canDraftWithRealRate } from "./draft-expense";
import { withOrgLock } from "./lock";
import {
  createExpenseFromSourceRecord,
  openFlagOn,
  type NotDraftableReason,
} from "./draft-source-record";
import { linkDocumentToExpense, type Tx } from "./link";
import type { Difference } from "./reconcile-types";
import { isTransmittedPurchase, purchaseNeedsPerson } from "./purchase";
import { canFillMissingVat, type AfterLink } from "./missing-vat";
import { SOURCE_RECORD_KIND } from "./types";
import { allItemsZeroRate, isDomesticSupplier } from "./vat-rule";

const FLAG_ACTIONS = [
  "use_source",
  "keep",
  "dismiss",
  "not_duplicate",
] as const;

export type FlagAction = (typeof FLAG_ACTIONS)[number];

/**
 * The provider's builder for a received credit note settled by a person. It
 * runs `onBooked` in its own transaction after the booking, so the flag closes
 * with the expense or not at all. A document it cannot book comes back
 * `refused` with the reason; nothing is booked then.
 */
export type FlagBuild = (
  row: InboundDocument,
  onBooked: (tx: Tx) => Promise<void>,
) => Promise<
  | { expenseId: string }
  | { flagIds: string[] }
  | { refused: NotDraftableReason }
>;

/** Thrown inside the booking when the flag is no longer open: rolls it back. */
class FlagGoneError extends Error {}

export type ResolveFlagResult =
  | { kind: "resolved" }
  | { kind: "dismissed" }
  | { kind: "created"; expenseId: string }
  | { kind: "not_found" }
  | { kind: "unsupported"; reason?: NotDraftableReason };

/**
 * Keeping the existing record or dismissing the flag settles the source row
 * too, so it does not linger as an unprocessed record. The row is only
 * ignored once its last open flag is settled.
 */
async function ignoreUnlinkedSource(
  orgId: string,
  inboundDocumentId: string,
  action: "keep" | "dismiss",
) {
  await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: action === "keep" ? "kept_existing" : "flag_dismissed",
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

/**
 * "Not a duplicate" on a supplier credit note: the provider's builder books
 * the negative expense, as a sync with no flag would, and closes the flag in
 * the same transaction (a booking without the close, or the close without the
 * booking, cannot happen). The row is read again in the organisation's turn;
 * one that is no longer waiting, or whose flag was closed meanwhile, is
 * `not_found`.
 */
async function bookCreditNoteNotDuplicate(
  orgId: string,
  flag: { id: string; inboundDocumentId: string },
  build: FlagBuild,
): Promise<ResolveFlagResult> {
  return withOrgLock(orgId, async (): Promise<ResolveFlagResult> => {
    const [row] = await db
      .select()
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, flag.inboundDocumentId),
          eq(inboundDocuments.orgId, orgId),
        ),
      );
    if (
      !row ||
      row.status !== INBOUND_DOCUMENT_STATUS.UNMATCHED ||
      row.matchedExpenseId ||
      row.matchedInvoiceId ||
      row.matchedCreditNoteId
    ) {
      return { kind: "not_found" };
    }
    const usable = await canDraftWithRealRate(orgId, {
      currency: row.currency,
      issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
    });
    if (!usable) return { kind: "unsupported", reason: "currency" };
    let built;
    try {
      built = await build(row, async (tx) => {
        if (
          !(await closeFlag(tx, orgId, flag.id, DOCUMENT_FLAG_STATUS.RESOLVED))
        ) {
          throw new FlagGoneError();
        }
      });
    } catch (err) {
      if (err instanceof FlagGoneError) return { kind: "not_found" };
      throw err;
    }
    if ("refused" in built) {
      return { kind: "unsupported", reason: built.refused };
    }
    // The builder raised its own flag: this one stays for the person.
    if ("flagIds" in built) {
      return { kind: "unsupported", reason: "amount_mismatch" };
    }
    return { kind: "created", expenseId: built.expenseId };
  });
}

/** "Not a duplicate": drafts the received record as its own expense. */
async function resolveNotDuplicate(
  orgId: string,
  flag: { id: string; kind: string; inboundDocumentId: string | null },
  afterLink?: AfterLink,
  build?: FlagBuild,
): Promise<ResolveFlagResult> {
  if (
    flag.kind !== DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE ||
    !flag.inboundDocumentId
  ) {
    return { kind: "unsupported" };
  }
  if (build && (await isReceivedCreditNote(orgId, flag.inboundDocumentId))) {
    return bookCreditNoteNotDuplicate(
      orgId,
      { id: flag.id, inboundDocumentId: flag.inboundDocumentId },
      build,
    );
  }
  const drafted = await createExpenseFromSourceRecord(
    orgId,
    flag.inboundDocumentId,
    { closeFlagId: flag.id, afterLink },
  );
  if (drafted.kind === "created" || drafted.kind === "exists") {
    return { kind: "created", expenseId: drafted.expenseId };
  }
  return drafted.kind === "unsupported"
    ? { kind: "unsupported", reason: drafted.reason }
    : { kind: "not_found" };
}

/**
 * "It is a duplicate" and "Keep mine" on a mail file mean the file belongs to
 * the expense the flag names: the record is linked to it and its PDF attached,
 * once, with the amounts left as they are. One transaction: a second click,
 * a second tab or an expense that is gone changes nothing and is `not_found`.
 * The link takes the expense lock inside the org, so a file never reaches
 * another organisation's expense.
 */
async function linkMailFile(
  orgId: string,
  flag: { id: string; expenseId: string; inboundDocumentId: string },
  status: string,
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
      if (!(await closeFlag(tx, orgId, flag.id, status))) return false;
      const linked = await linkDocumentToExpense(
        tx,
        orgId,
        doc,
        flag.expenseId,
        INBOUND_DOCUMENT_LINK_METHOD.ENTERED,
      );
      if (!linked) tx.rollback();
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
 * A received credit note a sync would have booked: a purchase with no review
 * reason. Any other row (an issued one, one a person must review) goes to the
 * same checks as every other draft.
 */
async function isReceivedCreditNote(
  orgId: string,
  docId: string,
): Promise<boolean> {
  const [doc] = await db
    .select({
      kind: inboundDocuments.kind,
      direction: inboundDocuments.direction,
      reviewReason: inboundDocuments.reviewReason,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  return (
    doc?.kind === SOURCE_RECORD_KIND.CREDIT_NOTE &&
    doc.direction === "purchase" &&
    doc.reviewReason === null
  );
}

async function isMailFile(orgId: string, docId: string): Promise<boolean> {
  const [doc] = await db
    .select({ source: inboundDocuments.source })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  return doc?.source === INBOUND_DOCUMENT_SOURCE.MAILBOX;
}

/** What "Use myDATA values" would leave on the expense, from the stored rows. */
async function sourceProposal(
  orgId: string,
  doc: InboundDocument,
  expense: Expense | undefined,
  afterLink?: AfterLink,
) {
  const mayFill =
    !!expense &&
    !!afterLink?.prepare &&
    (await canFillMissingVat(db, orgId, expense, true));
  return prepareSourceOverwrite({
    doc,
    isPurchase: isTransmittedPurchase(doc),
    needsPerson: purchaseNeedsPerson(doc),
    expense: expense ?? null,
    fill: mayFill ? (afterLink?.prepare?.(doc) ?? null) : null,
  });
}

/** "Use myDATA values": scales the expense to the tax office total. */
async function overwriteWithSourceTotal(
  orgId: string,
  flag: {
    id: string;
    kind: string;
    expenseId: string | null;
    inboundDocumentId: string | null;
  },
  status: string,
  afterLink?: AfterLink,
): Promise<ResolveFlagResult> {
  if (
    flag.kind !== DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH ||
    !flag.expenseId ||
    !flag.inboundDocumentId
  ) {
    return { kind: "unsupported" };
  }
  const expenseId = flag.expenseId;
  const [doc] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, flag.inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
  // Only a document from the tax office may overwrite the amounts: a received
  // one, or a transmitted purchase (a sale is the user's own, not the supplier's).
  // The same proposal the card was offered on, so a button shown is a button that works.
  const [expense] = doc
    ? await db
        .select()
        .from(expenses)
        .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)))
    : [];
  const proposal = doc
    ? await sourceProposal(orgId, doc, expense, afterLink)
    : null;
  if (!doc || !proposal) {
    return { kind: "unsupported" };
  }

  const result = await db
    .transaction(async (tx) => {
      if (!(await closeFlag(tx, orgId, flag.id, status))) return "stale";
      if (!(await applySourceTotal(tx, orgId, expenseId, doc))) {
        tx.rollback();
      }
      if (!doc.matchedExpenseId) {
        await linkDocumentToExpense(
          tx,
          orgId,
          doc,
          expenseId,
          INBOUND_DOCUMENT_LINK_METHOD.MANUAL,
        );
      }
      // The total is the record's now, so the lines can follow it.
      await afterLink?.(tx, doc, expenseId, { allowEdited: true });
      // Scaling keeps the old VAT share: it must now be the VAT the record books.
      const [after] = await tx
        .select({ taxAmount: expenses.taxAmount })
        .from(expenses)
        .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
      if (!after || !bookedVatAgrees(doc, after)) tx.rollback();
      return "applied";
    })
    .catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) return "unsupported";
      throw err;
    });
  if (result === "stale") return { kind: "not_found" };
  if (result === "unsupported") return { kind: "unsupported" };
  return { kind: "resolved" };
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
    if (!(await closeFlag(tx, orgId, flag.id, status))) return false;
    if (doc && flag.expenseId) await afterLink?.(tx, doc, flag.expenseId);
    return true;
  });
}

/**
 * Settles one open flag. `use_source` only applies to `amount_mismatch`
 * flags (any other kind is `unsupported`, nothing changes) and scales the expense and its items to the
 * source total and links the source row when it is not linked yet, with
 * method `manual`; it is `unsupported` when the currencies differ, the
 * expense total is zero, or the VAT would not match the record's.
 * `keep` leaves the expense untouched and resolves.
 * `not_duplicate` only applies to `possible_duplicate` flags: it drafts an
 * expense from the stored source record and closes the flag in one step, and
 * is `unsupported` (flag stays open) when the record cannot be drafted. For
 * a received credit note (a purchase with no review reason) it books the
 * negative expense through `build`, the provider's builder, and closes the
 * flag in the builder's transaction; any other row is checked like every other
 * draft (an issued credit note is `unsupported`).
 * `dismiss` closes the flag without a decision. `keep` and `dismiss` also
 * set an unlinked source row to IGNORED once no other open flag points at
 * it. Reads and writes are scoped to `orgId`. `action` and `flagId` come from a caller and are checked at run
 * time: an unknown action is `unsupported` and changes nothing; an id that is
 * not a UUID is `not_found`.
 */
export async function resolveFlag(
  orgId: string,
  flagId: string,
  action: FlagAction,
  afterLink?: AfterLink,
  build?: FlagBuild,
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

  if (action === "not_duplicate")
    return resolveNotDuplicate(orgId, flag, afterLink, build);

  const status =
    action === "dismiss"
      ? DOCUMENT_FLAG_STATUS.DISMISSED
      : DOCUMENT_FLAG_STATUS.RESOLVED;

  if (action === "use_source") {
    return overwriteWithSourceTotal(orgId, flag, status, afterLink);
  }

  if (
    (flag.kind === DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE ||
      flag.kind === DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH) &&
    flag.expenseId &&
    flag.inboundDocumentId &&
    (await isMailFile(orgId, flag.inboundDocumentId))
  ) {
    return linkMailFile(
      orgId,
      {
        id: flag.id,
        expenseId: flag.expenseId,
        inboundDocumentId: flag.inboundDocumentId,
      },
      status,
    );
  }

  if (!(await closeAndFill(orgId, flag, status, afterLink))) {
    return { kind: "not_found" };
  }
  if (flag.inboundDocumentId) {
    await ignoreUnlinkedSource(orgId, flag.inboundDocumentId, action);
  }
  return { kind: action === "dismiss" ? "dismissed" : "resolved" };
}

export type ConfirmNoVatResult =
  | { kind: "confirmed" }
  | { kind: "not_found" }
  | { kind: "unsupported" };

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
          },
        })
        .returning({ id: documentFlags.id });
  const id = (inserted ?? existing).id;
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
 * that the list shows as missing VAT (domestic supplier, every item at a zero
 * rate) can be confirmed; any other is `unsupported` and gets no flag.
 * `not_found` when the expense is not in the org.
 */
export async function confirmNoVat(
  orgId: string,
  expenseId: string,
): Promise<ConfirmNoVatResult> {
  if (!isUuid(expenseId)) return { kind: "not_found" };
  return db.transaction(async (tx) => {
    const [expense] = await tx
      .select({ id: expenses.id, contactId: expenses.contactId })
      .from(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)))
      .for("update");
    if (!expense) return { kind: "not_found" };

    const [org] = await tx
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const [contact] = expense.contactId
      ? await tx
          .select({ countryCode: contacts.countryCode })
          .from(contacts)
          .where(
            and(eq(contacts.id, expense.contactId), eq(contacts.orgId, orgId)),
          )
      : [];
    const items = await tx
      .select({ taxRate: expenseItems.taxRate })
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, expenseId));
    if (
      !isDomesticSupplier(
        contact?.countryCode ?? null,
        org?.countryCode ?? null,
      ) ||
      !allItemsZeroRate(items.map((item) => item.taxRate))
    ) {
      return { kind: "unsupported" };
    }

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
