import {
  and,
  eq,
  isNull,
  notExists,
  sql,
  TransactionRollbackError,
} from "drizzle-orm";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { insertDraftExpense, type PreparedDraftExpense } from "@/lib/expenses";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import {
  draftKeyFor,
  draftOptionsFor,
  findDraftForRow,
  isDraftFor,
} from "./draft-expense";
import { linkDocumentToExpense, type Tx } from "./link";
import type { AfterLink } from "./missing-vat";
import { purchaseSupplier } from "./purchase";

/** Thrown when the draft made for a row books a VAT the record disagrees with. */
export class KeyedDraftVatMismatchError extends Error {
  readonly expenseId: string;
  constructor(expenseId: string) {
    super("The draft made for this record books a different VAT");
    this.name = "KeyedDraftVatMismatchError";
    this.expenseId = expenseId;
  }
}

/** Subquery: an open flag of this org on the outer `inbound_document` row. */
export const openFlagOn = (orgId: string) =>
  db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, inboundDocuments.id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );

export interface ClaimOptions {
  /** The open flag to close with the claim; without it an open flag blocks. */
  closeFlagId?: string;
  /**
   * The row had no amount when the caller read it. The claim fails when a
   * reading has been saved since: the caller worked from a stale row.
   */
  wasUnread?: boolean;
}

/**
 * Filled in by a claim that made no draft. `freshMismatch` is set when no
 * keyed draft existed and the record's booked VAT disagrees with the tax the
 * fresh draft would book; the caller raises the flag after the transaction.
 */
export interface FreshOutcome {
  freshMismatch?: boolean;
}

/**
 * Runs `work` in one transaction. When it returns null, or throws, nothing it
 * wrote stays. Returns null for a lost claim or a failed step.
 */
export async function inOneTransaction<T>(
  work: (tx: Tx) => Promise<T | null>,
): Promise<T | null> {
  return db
    .transaction(async (tx) => {
      const result = await work(tx);
      if (result === null) return tx.rollback();
      return result;
    })
    .catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) return null;
      throw err;
    });
}

/**
 * The step before a link of a stored row to an expense (not the flag actions,
 * invoice links or the myDATA builder): takes the row while it is still
 * unmatched (and unflagged, unless the flag is closed here), and closes the
 * flag. False means someone else got there first, or the flag was settled
 * elsewhere: the caller must change nothing more.
 */
export async function claimRow(
  tx: Tx,
  orgId: string,
  rowId: string,
  options: ClaimOptions = {},
): Promise<boolean> {
  const claimed = await tx
    .update(inboundDocuments)
    .set({ updatedAt: new Date() })
    .where(
      and(
        eq(inboundDocuments.id, rowId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        // A flag raised since the caller looked still blocks the claim.
        options.closeFlagId ? undefined : notExists(openFlagOn(orgId)),
        options.wasUnread ? isNull(inboundDocuments.amount) : undefined,
      ),
    )
    .returning({ id: inboundDocuments.id });
  if (claimed.length === 0) return false;
  if (!options.closeFlagId) return true;
  return closeFlag(
    tx,
    orgId,
    options.closeFlagId,
    DOCUMENT_FLAG_STATUS.RESOLVED,
  );
}

/** Claims the row and links it to an existing expense, in `tx`. */
export async function claimAndLink(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  expenseId: string,
  method: string,
  options: ClaimOptions = {},
): Promise<boolean> {
  if (!(await claimRow(tx, orgId, row.id, options))) return false;
  return linkDocumentToExpense(tx, orgId, row, expenseId, method);
}

export type LinkAndFillResult = "linked" | "lost" | "vat_differs";

/**
 * Claims the row, links it to an expense and lets `afterLink` fill in what the
 * expense lacks, in one transaction. A match may count an expense with no VAT
 * yet as the same document because the fill will give it the record's VAT; if
 * the fill did not (lines that do not build, another currency) the link is
 * undone and the result is `vat_differs`, for the caller to flag. `lost` means
 * someone else claimed the row or the target is gone.
 */
export async function linkAndFill(
  orgId: string,
  row: InboundDocument,
  expenseId: string,
  method: string,
  options: ClaimOptions & { afterLink?: AfterLink } = {},
): Promise<LinkAndFillResult> {
  const { afterLink, ...claim } = options;
  let result: LinkAndFillResult = "lost";
  await inOneTransaction(async (tx) => {
    if (!(await claimAndLink(tx, orgId, row, expenseId, method, claim))) {
      return null;
    }
    await afterLink?.(tx, row, expenseId);
    const [after] = await tx
      .select({ taxAmount: expenses.taxAmount })
      .from(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
    if (!after || !bookedVatAgrees(row, after)) {
      result = "vat_differs";
      return null;
    }
    result = "linked";
    return true;
  });
  return result;
}

/**
 * Claims the row, makes its draft expense and links the two, in `tx`, so a
 * failure at any step leaves no draft behind. Returns the expense id, or null.
 *
 * A draft left under the row's key by an older, two-step try is reused only
 * when its total, currency and booked VAT agree with the row's. Another one
 * is left alone (it may have been edited) and this draft is made without the
 * key. A keyed draft whose VAT the record disagrees with throws
 * `KeyedDraftVatMismatchError`, and the transaction rolls back. A fresh draft
 * books tax 0.00; when the record's booked VAT disagrees with it, the claim
 * sets `outcome.freshMismatch` and returns null without writing anything.
 */
export async function claimDraftAndLink(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  prepared: PreparedDraftExpense,
  method: string,
  options: ClaimOptions = {},
  outcome: FreshOutcome = {},
): Promise<string | null> {
  // Only a purchase among the transmitted records may become an expense; a
  // sale would be booked as one.
  if (
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    !(await purchaseSupplier(row))
  ) {
    throw new Error("A transmitted sale cannot become an expense");
  }
  if (!(await claimRow(tx, orgId, row.id, options))) return null;
  const left = await findDraftForRow(tx, orgId, row.id);
  const reusable =
    left &&
    isDraftFor(left, {
      amount: prepared.totals.total,
      currency: prepared.currencyCode,
    });
  // As with a link by number: a keyed draft that books a different VAT is not
  // adopted. The throw rolls the claim back; the caller raises the flag.
  if (reusable && !bookedVatAgrees(row, { taxAmount: left.taxAmount }))
    throw new KeyedDraftVatMismatchError(left.id);
  // A fresh draft books tax 0.00. When the record's booked VAT disagrees, no
  // draft is made: the caller raises the flag and leaves the row unmatched.
  if (
    !reusable &&
    !bookedVatAgrees(row, { taxAmount: prepared.totals.taxAmount })
  ) {
    outcome.freshMismatch = true;
    return null;
  }
  const expenseId = reusable
    ? left.id
    : (
        await insertDraftExpense(
          tx,
          orgId,
          prepared,
          draftOptionsFor(row.source, left ? undefined : draftKeyFor(row.id)),
        )
      ).expense.id;
  return (await linkDocumentToExpense(tx, orgId, row, expenseId, method))
    ? expenseId
    : null;
}
