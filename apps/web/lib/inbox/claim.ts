import {
  and,
  eq,
  isNull,
  notExists,
  sql,
  TransactionRollbackError,
} from "drizzle-orm";
import { lockPeriods } from "@/lib/books";
import {
  documentFlags,
  type Document,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  type InboxItem,
  type InboxItemLinkMethod,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { billHeldBy, insertBill } from "./bill-draft";
import { fillBillVat } from "./bill-fill";
import { signedBillTotal } from "./bill-total";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import { isDraftFor, plannedTotals, type DraftPlan } from "./draft-expense";
import { linkDocumentToBill, lockBill, type Tx } from "./link";
import type { AfterLink } from "./missing-vat";
import { isTransmittedPurchase } from "./purchase";
import type { WriteFailure } from "./reconcile-types";
import { signedAmount } from "./signed-amount";

/** Subquery: an open flag of this org on the outer `inbox_item` row. */
export const openFlagOn = (db: Db, orgId: string) =>
  db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItems.id),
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
 * The step before linking a stored row to a bill: takes the row while it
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
    .update(inboxItems)
    .set({ updatedAt: new Date() })
    .where(
      and(
        eq(inboxItems.id, rowId),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
        // A record for review is decided by a person, never claimed by a machine.
        isNull(inboxItems.reviewReason),
        // A flag raised since the caller looked still blocks the claim.
        options.closeFlagId ? undefined : notExists(openFlagOn(tx, orgId)),
        options.wasUnread ? isNull(inboxItems.amount) : undefined,
      ),
    )
    .returning({ id: inboxItems.id });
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

/** Recheck the matched bill under lock, then link it and fill its VAT. */
async function fillAndLink(
  tx: Tx,
  orgId: string,
  row: InboxItem,
  bill: Document,
  method: InboxItemLinkMethod,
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
  const fill = afterLink?.prepare(row);
  if (fill) await fillBillVat(tx, orgId, bill.id, row, fill);
  const after = await lockBill(tx, orgId, bill.id);
  return after && bookedVatAgrees(row, { taxAmount: after.vatTotal })
    ? "linked"
    : "amount_differs";
}

/**
 * Claims the row and fills and links the bill, in the caller's `tx`; the
 * caller rolls back unless the result is "linked".
 */
export async function claimAndFill(
  tx: Tx,
  orgId: string,
  row: InboxItem,
  documentId: string,
  method: InboxItemLinkMethod,
  options: ClaimOptions & {
    afterLink?: AfterLink;
    amount?: string | null;
  } = {},
): Promise<LinkAndFillResult> {
  // A stored credit note is unsigned; the bill it links to shows negative.
  const {
    afterLink,
    amount = signedAmount(row.kind, row.amount),
    ...claim
  } = options;
  // The bill first, then the record: the order of every other writer.
  const bill = await lockBill(tx, orgId, documentId);
  if (!bill || !(await claimRow(tx, orgId, row.id, claim))) return "lost";
  const basis = { amount, currency: row.currency };
  return fillAndLink(tx, orgId, row, bill, method, basis, afterLink);
}

/** The write of `insertKeyedDraft`, after the claim. */
async function insertKeyedBill(
  tx: Tx,
  orgId: string,
  row: InboxItem,
  plan: DraftPlan,
  key: string,
  method: InboxItemLinkMethod,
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
    const linked = await fillAndLink(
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
        : { failed: "amount_differs", documentId: id };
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
 * Claims the row, inserts the planned bill under key and links them in tx.
 * Locks the document the key holds before claiming; on failure the caller
 * rolls back. amount_differs when the key belongs to another record of the same
 * document whose total, currency or VAT differs from the plan.
 */
export async function insertKeyedDraft(
  tx: Tx,
  orgId: string,
  row: InboxItem,
  plan: DraftPlan,
  key: string,
  method: InboxItemLinkMethod,
  options: ClaimOptions & {
    afterLink?: AfterLink;
    /** Called when the key already held a bill that this record joined. */
    onReuse?: () => void;
    /** The older bill a card about the new one will name: locked before the claim. */
    suggestionOf?: string;
  } = {},
): Promise<string | WriteFailure> {
  if (
    row.source === INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED &&
    !isTransmittedPurchase(row)
  ) {
    throw new Error("A transmitted sale cannot become a bill");
  }
  const { afterLink, onReuse, suggestionOf, ...claim } = options;
  await lockPeriods(tx, orgId, "shared");
  // Every document this write will touch is locked before the record is
  // claimed. The draft itself is new, or already held by the key: that one first.
  const held = (await billHeldBy(tx, orgId, key))?.id;
  if (held) await lockBill(tx, orgId, held);
  else if (suggestionOf) await lockBill(tx, orgId, suggestionOf);
  if (!(await claimRow(tx, orgId, row.id, claim))) return { failed: "lost" };
  return insertKeyedBill(tx, orgId, row, plan, key, method, {
    afterLink,
    onReuse,
  });
}
