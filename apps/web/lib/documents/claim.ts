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
import type { Db } from "@opentab/db";
import type { Kind } from "@/lib/books";
import { insertDraftExpense, lockExpense } from "@/lib/expenses";
import { isBill } from "./bill-candidates";
import { signedBillTotal } from "./bill-total";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import { draftOptionsFor, isDraftFor, type DraftPlan } from "./draft-expense";
import {
  linkDocumentToBill,
  linkDocumentToExpense,
  lockBill,
  type Tx,
} from "./link";
import type { AfterLink } from "./missing-vat";
import { isTransmittedPurchase } from "./purchase";
import type { WriteFailure } from "./reconcile-types";
import { signedAmount } from "./signed-amount";

/** Subquery: an open flag of this org on the outer `inbound_document` row. */
export const openFlagOn = (db: Db, orgId: string) =>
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
  /** The kinds whose rows live in `document`; defaults to `DOCUMENT_READ_KINDS`. */
  documentKinds?: readonly Kind[];
}

/**
 * Runs `work` in one transaction. When it returns null, or throws, nothing it
 * wrote stays. Returns null for a lost claim or a failed step.
 */
export async function inOneTransaction<T>(
  db: Db,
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
 * The step before linking a stored row to an expense: takes the row while it
 * is still unmatched (and unflagged, unless this closes the flag) and closes
 * the flag. False means another caller won or the flag settled elsewhere; the
 * caller must change nothing more.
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
        options.closeFlagId ? undefined : notExists(openFlagOn(tx, orgId)),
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

/** The expense a draft key already holds, read without a lock. */
export async function expenseHeldBy(
  tx: Tx,
  orgId: string,
  key: string,
): Promise<string | null> {
  const [held] = await tx
    .select({ id: expenses.id })
    .from(expenses)
    .where(
      and(eq(expenses.orgId, orgId), eq(expenses.importIdempotencyKey, key)),
    );
  return held?.id ?? null;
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
 * The bill's twin of `fillAndLink`: the bill is locked first, then the row is
 * claimed, compared and linked. A VAT fill (`afterLink`) is not written on
 * bills yet, so a record whose VAT differs stays "amount_differs".
 */
async function claimAndFillBill(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  billId: string,
  method: string,
  claim: ClaimOptions,
  amount: string | null,
): Promise<LinkAndFillResult> {
  const bill = await lockBill(tx, orgId, billId);
  if (!bill) return "lost";
  if (!(await claimRow(tx, orgId, row.id, claim))) return "lost";
  const differs =
    amount !== null
      ? !isDraftFor(
          { total: signedBillTotal(bill), currencyCode: bill.currencyCode },
          { amount, currency: row.currency },
        )
      : !!row.currency && bill.currencyCode !== row.currency.toUpperCase();
  if (differs) return "amount_differs";
  if (!(await linkDocumentToBill(tx, orgId, row, billId, method))) {
    return "lost";
  }
  return bookedVatAgrees(row, { taxAmount: bill.vatTotal })
    ? "linked"
    : "amount_differs";
}

/**
 * Claims the row and fills and links the expense, in the caller's `tx`; the
 * caller rolls back unless the result is "linked". An id that is a bill in
 * `document` goes the same way through `claimAndFillBill`.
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
  if (await isBill(tx, orgId, expenseId, claim.documentKinds)) {
    return claimAndFillBill(tx, orgId, row, expenseId, method, claim, amount);
  }
  // The expense first, then the record: the order of every other writer.
  if (!(await lockExpense(tx, orgId, expenseId))) return "lost";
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
 * Claims the row, inserts the planned expense under key and links them in tx.
 * Locks the keyed expense before claiming; on failure the caller rolls back.
 * amount_differs when the key belongs to another record of the same document
 * whose total, currency or VAT differs from the plan.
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
    /** The older expense a card about the new draft will name: locked before the claim. */
    suggestionOf?: string;
    /** The older record is a bill in `document`, not an expense. */
    suggestionOfBill?: boolean;
  } = {},
): Promise<string | WriteFailure> {
  if (
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    !isTransmittedPurchase(row)
  ) {
    throw new Error("A transmitted sale cannot become an expense");
  }
  const { afterLink, onReuse, suggestionOf, suggestionOfBill, ...claim } =
    options;
  // Every expense this write will touch is locked before the record is claimed.
  // The draft itself is new, or already held by the key: that one first.
  const held = await expenseHeldBy(tx, orgId, key);
  if (held) await lockExpense(tx, orgId, held);
  else if (suggestionOf) {
    if (suggestionOfBill) await lockBill(tx, orgId, suggestionOf);
    else await lockExpense(tx, orgId, suggestionOf);
  }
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
