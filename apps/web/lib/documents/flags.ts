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
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { applySourceLines } from "./apply-source";
import { isUuid } from "./ids";
import { closeFlag } from "./close-flag";
import {
  createExpenseFromSourceRecord,
  openFlagOn,
  type NotDraftableReason,
} from "./draft-source-record";
import { linkDocumentToExpense, type Tx } from "./link";
import { purchaseSupplier } from "./purchase";
import { sourceRecordLines } from "./source-values";
import type { AfterLink } from "./missing-vat";
import { allItemsZeroRate, isDomesticSupplier } from "./vat-rule";
import { vatStatedBySource } from "./vat-stated";

const FLAG_ACTIONS = [
  "use_source",
  "keep",
  "dismiss",
  "not_duplicate",
] as const;

export type FlagAction = (typeof FLAG_ACTIONS)[number];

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

/** "Not a duplicate": drafts the received record as its own expense. */
async function resolveNotDuplicate(
  orgId: string,
  flag: { id: string; kind: string; inboundDocumentId: string | null },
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
    { closeFlagId: flag.id },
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

async function isMailFile(orgId: string, docId: string): Promise<boolean> {
  const [doc] = await db
    .select({ source: inboundDocuments.source })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  return doc?.source === INBOUND_DOCUMENT_SOURCE.MAILBOX;
}

/**
 * "Use myDATA values": the expense takes the record's lines and total in one
 * step (`sourceRecordLines`). It is `unsupported` when the record gives no
 * lines, or they do not fit the expense (`sourceValuesFor`): nothing changes.
 */
async function overwriteWithSourceTotal(
  orgId: string,
  flag: {
    id: string;
    kind: string;
    expenseId: string | null;
    inboundDocumentId: string | null;
  },
  status: string,
  userId: string | null,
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
  // Only a tax office record gives lines; a sale is the user's own.
  const lines = doc ? await sourceRecordLines(doc) : null;
  if (!doc || !lines) return { kind: "unsupported" };

  // The record has to end up linked to this expense: when the link fails (the
  // record was ignored or linked elsewhere meanwhile) the whole step rolls back.
  type Outcome = "stale" | "unsupported" | "unlinked" | "applied";
  let outcome = "applied" as Outcome;
  await db
    .transaction(async (tx) => {
      if (!(await closeFlag(tx, orgId, flag.id, status))) {
        outcome = "stale";
        return;
      }
      if (!(await applySourceLines(tx, orgId, expenseId, doc, lines, userId))) {
        outcome = "unsupported";
        tx.rollback();
      }
      if (
        !doc.matchedExpenseId &&
        !(await linkDocumentToExpense(
          tx,
          orgId,
          doc,
          expenseId,
          INBOUND_DOCUMENT_LINK_METHOD.MANUAL,
        ))
      ) {
        outcome = "unlinked";
        tx.rollback();
      }
    })
    .catch((err: unknown) => {
      if (!(err instanceof TransactionRollbackError)) throw err;
    });
  if (outcome === "stale" || outcome === "unlinked") {
    return { kind: "not_found" };
  }
  if (outcome === "unsupported") return { kind: "unsupported" };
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
 * flags (any other kind is `unsupported`, nothing changes) and sets the expense
 * to the source's lines and total and links the source row when it is not
 * linked yet, with method `manual`; it is `unsupported` when the record gives
 * no lines that fit the expense (see `sourceValuesFor`). `keep` leaves the expense untouched and resolves.
 * `not_duplicate` only applies to `possible_duplicate` flags: it drafts an
 * expense from the stored source record and closes the flag in one step, and
 * is `unsupported` (flag stays open) when the record cannot be drafted.
 * `dismiss` closes the flag without a decision. `keep` and `dismiss` also
 * set an unlinked source row to IGNORED once no other open flag points at
 * it. Reads and writes are scoped to `orgId`. `action` and `flagId` come from a caller and are checked at run
 * time: an unknown action is `unsupported` and changes nothing; an id that is
 * not a UUID is `not_found`. `userId` is who chose it (null for a system caller), for the audit row of
 * `use_source`.
 */
export async function resolveFlag(
  orgId: string,
  flagId: string,
  action: FlagAction,
  userId: string | null,
  afterLink?: AfterLink,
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

  if (action === "not_duplicate") return resolveNotDuplicate(orgId, flag);

  const status =
    action === "dismiss"
      ? DOCUMENT_FLAG_STATUS.DISMISSED
      : DOCUMENT_FLAG_STATUS.RESOLVED;

  if (action === "use_source") {
    return overwriteWithSourceTotal(orgId, flag, status, userId);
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
 * Opens an `amount_mismatch` flag for a drafted expense whose total cannot
 * follow the source document (or, with no expense, for a document that is not
 * drafted at all), so the user checks it on the to-do list. Returns the new
 * flag's id, or undefined when one exists. A flag
 * of this kind for the same source row, open or already handled, is never
 * raised twice. Meant to run in the same transaction as the draft.
 */
export async function raiseAmountMismatch(
  tx: Tx,
  orgId: string,
  target: {
    expenseId: string | null;
    inboundDocumentId: string;
    documentAmount: string;
    canonicalAmount: string | null;
  },
): Promise<string | undefined> {
  const [existing] = await tx
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, target.inboundDocumentId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
      ),
    )
    .limit(1);
  if (existing) return undefined;
  const [flag] = await tx
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      expenseId: target.expenseId,
      inboundDocumentId: target.inboundDocumentId,
      detailJson: {
        documentAmount: target.documentAmount,
        canonicalAmount: target.canonicalAmount,
      },
    })
    .returning({ id: documentFlags.id });
  return flag?.id;
}

/**
 * Records that a zero-VAT expense is correct, so it never shows up as
 * `expense_missing_vat` again. Idempotent, also for parallel calls: the
 * expense row is locked while the flag is checked and added. Only an expense
 * that the list shows as missing VAT (domestic supplier, every item at a zero
 * rate, with no linked tax office record that states the VAT) can be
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
    const [stated] = await vatStatedBySource(tx, orgId, expenseId).limit(1);
    if (stated) return { kind: "unsupported" };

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
