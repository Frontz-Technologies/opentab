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
import {
  insertDraftExpense,
  lockExpense,
  type PreparedDraftExpense,
} from "@/lib/expenses";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import {
  draftKeyFor,
  draftOptionsFor,
  findDraftForRow,
  hasLinkedRecord,
  isDraftFor,
  type DraftPlan,
} from "./draft-expense";
import { linkDocumentToExpense, type Tx } from "./link";
import type { AfterLink } from "./missing-vat";
import { isTransmittedPurchase } from "./purchase";
import type { WriteFailure } from "./reconcile-types";
import { signedAmount } from "./signed-amount";

/** Thrown when a reusable draft no longer agrees with the record. */
export class KeyedDraftMismatchError extends Error {
  readonly expenseId: string;
  constructor(expenseId: string) {
    super(
      "The draft made for this record has a different total, currency or VAT",
    );
    this.name = "KeyedDraftMismatchError";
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

/** A fresh draft would book different VAT; the caller flags it after rollback. */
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
        // A record for review is decided by a person, never claimed by a machine.
        isNull(inboundDocuments.reviewReason),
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

export type LinkAndFillResult = "linked" | "lost" | "amount_differs";

/** Recheck the matched expense under lock before filling or attaching. */
async function fillAndLink(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  expenseId: string,
  method: string,
  basis: { amount: string | null; currency: string | null },
  afterLink?: AfterLink,
): Promise<LinkAndFillResult> {
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense) return "lost";
  if (
    basis.amount !== null
      ? !isDraftFor(expense, basis)
      : basis.currency && expense.currencyCode !== basis.currency.toUpperCase()
  ) {
    return "amount_differs";
  }
  if (!(await linkDocumentToExpense(tx, orgId, row, expenseId, method))) {
    return "lost";
  }
  if (!afterLink)
    return bookedVatAgrees(row, expense) ? "linked" : "amount_differs";
  await afterLink(tx, row, expenseId);
  const [after] = await tx
    .select({ taxAmount: expenses.taxAmount })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  return after && bookedVatAgrees(row, after) ? "linked" : "amount_differs";
}

/**
 * Claims the row and fills and links the expense, in the caller's `tx`; the
 * caller rolls back unless the result is "linked".
 */
export async function claimAndFill(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  expenseId: string,
  method: string,
  options: ClaimOptions & {
    afterLink?: AfterLink;
    amount?: string | null;
  } = {},
): Promise<LinkAndFillResult> {
  // A stored credit note is unsigned; the expense it links to is negative.
  const {
    afterLink,
    amount = signedAmount(row.kind, row.amount),
    ...claim
  } = options;
  if (!(await claimRow(tx, orgId, row.id, claim))) return "lost";
  return fillAndLink(
    tx,
    orgId,
    row,
    expenseId,
    method,
    { amount, currency: row.currency },
    afterLink,
  );
}

/**
 * Claims the row, inserts the planned expense under `key` and links the two,
 * in the caller's `tx`. A failure is returned, and the caller rolls back. When
 * the key is already taken by another record of the same document, the expense
 * is checked against the plan (total, currency) and the row's VAT before it is linked, so a
 * record with other values never joins it: `amount_differs` names it.
 */
export async function insertKeyedDraft(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  plan: DraftPlan,
  key: string,
  method: string,
  options: ClaimOptions & {
    afterLink?: AfterLink;
    /** Called when the key already held an expense that this record joined. */
    onReuse?: () => void;
  } = {},
): Promise<string | WriteFailure> {
  if (
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    !isTransmittedPurchase(row)
  ) {
    throw new Error("A transmitted sale cannot become an expense");
  }
  const { afterLink, onReuse, ...claim } = options;
  if (!(await claimRow(tx, orgId, row.id, claim))) return { failed: "lost" };
  const { expense, created } = await insertDraftExpense(
    tx,
    orgId,
    plan.prepared,
    draftOptionsFor(row.source, key),
  );
  if (created && plan.trusted) {
    if (!(await linkDocumentToExpense(tx, orgId, row, expense.id, method))) {
      return { failed: "lost" };
    }
  } else {
    // The plan's own total carries the sign (a credit note is negative).
    const linked = await fillAndLink(
      tx,
      orgId,
      row,
      expense.id,
      method,
      {
        amount: plan.prepared.totals.total,
        currency: plan.prepared.currencyCode,
      },
      afterLink,
    );
    if (linked === "lost") return { failed: "lost" };
    if (linked === "amount_differs") {
      return created
        ? { failed: "amount_differs" }
        : { failed: "amount_differs", expenseId: expense.id };
    }
  }
  if (created) await plan.afterInsert?.(tx, expense);
  else onReuse?.();
  return expense.id;
}

/** Roll back on a lost claim or disagreement; only disagreements are flagged. */
export async function linkAndFill(
  orgId: string,
  row: InboundDocument,
  expenseId: string,
  method: string,
  options: Parameters<typeof claimAndFill>[5] = {},
): Promise<LinkAndFillResult> {
  let result: LinkAndFillResult = "lost";
  await inOneTransaction(async (tx) => {
    result = await claimAndFill(tx, orgId, row, expenseId, method, options);
    return result === "linked" ? true : null;
  });
  return result;
}

/**
 * Claims the row, makes its draft expense and links the two, in `tx`, so a
 * failure at any step leaves no draft behind. Returns the expense id, or null.
 *
 * A keyed or fresh draft goes through the same locked check and fill as a match.
 */
export async function claimDraftAndLink(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  prepared: PreparedDraftExpense,
  method: string,
  options: ClaimOptions & { afterLink?: AfterLink } = {},
  outcome: FreshOutcome = {},
): Promise<string | null> {
  // Only a purchase among the transmitted records may become an expense; a
  // sale would be booked as one.
  if (
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    !isTransmittedPurchase(row)
  ) {
    throw new Error("A transmitted sale cannot become an expense");
  }
  if (!(await claimRow(tx, orgId, row.id, options))) return null;
  const left = await findDraftForRow(tx, orgId, row);
  const basis = {
    amount: prepared.totals.total,
    currency: prepared.currencyCode,
  };
  const fill = (id: string) =>
    fillAndLink(tx, orgId, row, id, method, basis, options.afterLink);
  const keyed =
    left &&
    isDraftFor(left, basis) &&
    !(await hasLinkedRecord(tx, orgId, left.id))
      ? left
      : null;
  const expenseId =
    keyed?.id ??
    (
      await insertDraftExpense(
        tx,
        orgId,
        prepared,
        draftOptionsFor(row.source, left ? undefined : draftKeyFor(row)),
      )
    ).expense.id;
  const linked = await fill(expenseId);
  if (linked === "amount_differs") {
    if (keyed) throw new KeyedDraftMismatchError(keyed.id);
    outcome.freshMismatch = true;
    return null;
  }
  return linked === "linked" ? expenseId : null;
}
