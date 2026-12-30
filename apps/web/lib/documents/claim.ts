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
  type Document,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { insertDraftExpense, lockExpense } from "@/lib/expenses";
import { isBill } from "./bill-candidates";
import { billHeldBy, insertBill, type BillPlan } from "./bill-draft";
import { fillBillVat } from "./bill-fill";
import { signedBillTotal } from "./bill-total";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import {
  draftOptionsFor,
  isDraftFor,
  plannedTotals,
  type DraftPlan,
} from "./draft-expense";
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

/** The bill's twin of `fillAndLink`, on a bill the caller locked and a row it claimed. */
async function fillAndLinkBill(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  bill: Document,
  method: string,
  basis: { amount: string | null; currency: string | null },
  afterLink?: AfterLink,
): Promise<LinkAndFillResult> {
  const differs =
    basis.amount !== null
      ? !isDraftFor(
          { total: signedBillTotal(bill), currencyCode: bill.currencyCode },
          basis,
        )
      : !!basis.currency && bill.currencyCode !== basis.currency.toUpperCase();
  if (differs) return "amount_differs";
  if (!(await linkDocumentToBill(tx, orgId, row, bill.id, method))) {
    return "lost";
  }
  const fill = afterLink?.prepare?.(row);
  if (fill) await fillBillVat(tx, orgId, bill.id, row, fill.replacement);
  const after = await lockBill(tx, orgId, bill.id);
  return after && bookedVatAgrees(row, { taxAmount: after.vatTotal })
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
  if (await isBill(tx, orgId, expenseId)) {
    // The bill first, then the record: the order of every other writer.
    const bill = await lockBill(tx, orgId, expenseId);
    if (!bill || !(await claimRow(tx, orgId, row.id, claim))) return "lost";
    const basis = { amount, currency: row.currency };
    return fillAndLinkBill(tx, orgId, row, bill, method, basis, afterLink);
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

const lockDraft = (tx: Tx, orgId: string, id: string, bill: boolean) =>
  bill ? lockBill(tx, orgId, id) : lockExpense(tx, orgId, id);

/** The bill's half of `insertKeyedDraft`, after the claim. */
async function insertKeyedBill(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  plan: Extract<DraftPlan, { bill: BillPlan }>,
  key: string,
  method: string,
  options: { afterLink?: AfterLink; onReuse?: () => void },
): Promise<string | WriteFailure> {
  const { id, created } = await insertBill(tx, plan.bill, key);
  const bill = await lockBill(tx, orgId, id);
  if (!bill) return { failed: "lost" };
  if (created && plan.trusted) {
    if (!(await linkDocumentToBill(tx, orgId, row, id, method))) {
      return { failed: "lost" };
    }
  } else {
    const planned = {
      amount: plannedTotals(plan).total,
      currency: plan.bill.document.currencyCode,
    };
    const linked = await fillAndLinkBill(
      tx,
      orgId,
      row,
      bill,
      method,
      planned,
      options.afterLink,
    );
    if (linked === "lost") return { failed: "lost" };
    if (linked === "amount_differs") {
      return created
        ? { failed: "amount_differs" }
        : { failed: "amount_differs", expenseId: id };
    }
  }
  if (created) {
    await plan.afterInsert?.(tx, {
      id,
      total: signedBillTotal(bill),
      taxAmount: bill.vatTotal,
    });
  } else {
    options.onReuse?.();
  }
  return id;
}

/**
 * Claims the row, inserts the planned bill or expense under key and links them in tx.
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
  // Every document this write will touch is locked before the record is
  // claimed. The draft itself is new, or already held by the key: that one first.
  const held = plan.bill
    ? (await billHeldBy(tx, orgId, key))?.id
    : await expenseHeldBy(tx, orgId, key);
  if (held) await lockDraft(tx, orgId, held, !!plan.bill);
  else if (suggestionOf) {
    await lockDraft(tx, orgId, suggestionOf, !!suggestionOfBill);
  }
  if (!(await claimRow(tx, orgId, row.id, claim))) return { failed: "lost" };
  if (plan.bill) {
    return insertKeyedBill(tx, orgId, row, plan, key, method, {
      afterLink,
      onReuse,
    });
  }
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
