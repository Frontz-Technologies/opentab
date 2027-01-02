import { and, eq, TransactionRollbackError } from "drizzle-orm";
import {
  inboxItems,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_SOURCE,
  type Document,
  type InboxItem,
  type DocumentFlagStatus,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { recordActivityInTx } from "@/lib/activities";
import {
  InvalidContentError,
  Money,
  PeriodClosedError,
  normalizeDocumentNumber,
} from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { writeBillContent } from "./bill-fill";
import { signedBillTotal } from "./bill-total";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import type { ResolveFlagResult } from "./flags";
import { linkDocumentToBill, lockBill, type Tx } from "./link";
import type { AfterLink, PreparedVatFill } from "./missing-vat";
import { isTransmittedPurchase } from "./purchase";
import { isCredit } from "./document-kind";
import { cancelMarkOf } from "./stored-payload";

/** What the confirm dialog shows: the expense now, and the record's amounts as they will be written. */
export interface SourceChange {
  expenseTotal: string;
  expenseVat: string;
  recordTotal: string;
  recordVat: string;
}

/** Who chose it, and what they were shown (see `sourceChangeSchema`). */
export interface OverwriteContext {
  userId: string;
  /** The dialog's amounts: the write happens only if they still hold. */
  expected: SourceChange;
}

const signedVat = (bill: Pick<Document, "kind" | "vatTotal">) =>
  bill.kind === "supplier_credit" ? `-${bill.vatTotal}` : bill.vatTotal;

const same = (a: string, b: string) => new Money(a).eq(b);

/** Whether the tax record's lines can replace the bill's: not cancelled, same kind, currency and amounts. */
function fits(
  row: InboxItem,
  bill: Document,
  fill: PreparedVatFill | null | undefined,
): fill is PreparedVatFill {
  const fromTaxOffice =
    row.source === INBOX_ITEM_SOURCE.MYDATA_RECEIVED ||
    isTransmittedPurchase(row);
  return (
    !!fill &&
    fromTaxOffice &&
    !!row.amount &&
    row.reviewReason === null &&
    !cancelMarkOf(row.rawPayloadJson) &&
    isCredit(row.kind) === (bill.kind === "supplier_credit") &&
    (!row.currency || row.currency.toUpperCase() === bill.currencyCode) &&
    same(fill.total, row.amount) &&
    bookedVatAgrees(row, { taxAmount: fill.taxAmount })
  );
}

/**
 * What "Use myDATA values" would change on a bill, signed as the bill; null when
 * the record's lines cannot replace it.
 */
export function billSourceChange(
  row: InboxItem,
  bill: Document,
  fill: PreparedVatFill | null | undefined,
): { change: SourceChange; fill: PreparedVatFill } | null {
  // A record linked to another document can never be linked to this bill.
  if (row.documentId && row.documentId !== bill.id) return null;
  if (!fits(row, bill, fill)) return null;
  const sign = bill.kind === "supplier_credit" ? -1 : 1;
  const signed = (amount: string) => new Money(amount).times(sign).toFixed(2);
  return {
    fill,
    change: {
      expenseTotal: signedBillTotal(bill),
      expenseVat: signedVat(bill),
      recordTotal: signed(fill.total),
      recordVat: signed(fill.taxAmount),
    },
  };
}

/** The bill's amounts as its cards show them now. */
export const billAmounts = (bill: Document) => ({
  total: signedBillTotal(bill),
  taxAmount: signedVat(bill),
});

/** The record, locked after the bill, as every writer of the pair does. */
async function lockRow(tx: Tx, orgId: string, id: string) {
  const [row] = await tx
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.id, id), eq(inboxItems.orgId, orgId)))
    .for("update");
  return row;
}

type Outcome = ResolveFlagResult;

/** The write of "Use myDATA values" on a bill; a result other than `resolved` rolls it back. */
async function overwrite(
  tx: Tx,
  orgId: string,
  flag: { id: string; documentId: string; inboxItemId: string },
  status: DocumentFlagStatus,
  afterLink: AfterLink | undefined,
  { userId, expected }: OverwriteContext,
): Promise<Outcome> {
  const billId = flag.documentId;
  const bill = await lockBill(tx, orgId, billId);
  const row = bill && (await lockRow(tx, orgId, flag.inboxItemId));
  if (!bill || !row) return { kind: "not_found" };
  if (!(await closeFlag(tx, orgId, flag.id, status))) {
    return { kind: "not_found" };
  }
  const total = signedBillTotal(bill);
  if (
    !same(expected.expenseTotal, total) ||
    !same(expected.expenseVat, signedVat(bill))
  ) {
    return { kind: "changed" };
  }
  const next = billSourceChange(row, bill, afterLink?.prepare(row));
  if (!next) return { kind: "unsupported" };
  const { fill } = next;
  const { recordTotal, recordVat } = next.change;
  if (
    !same(expected.recordTotal, recordTotal) ||
    !same(expected.recordVat, recordVat)
  ) {
    return { kind: "changed" };
  }
  if (
    row.documentId !== billId &&
    !(await linkDocumentToBill(
      tx,
      orgId,
      row,
      billId,
      INBOX_ITEM_LINK_METHOD.MANUAL,
    ))
  ) {
    return { kind: "not_found" };
  }
  // The number and day a card asks about are taken with the lines.
  await writeBillContent(tx, orgId, bill, fill.content, {
    ...(row.documentNumber &&
      normalizeDocumentNumber(row.documentNumber) !==
        normalizeDocumentNumber(bill.number ?? "") && {
        number: row.documentNumber,
      }),
    ...(row.issueDate && { issueDate: row.issueDate }),
  });
  await recordActivityInTx(tx, {
    orgId,
    entityType: ENTITY_TYPE.DOCUMENT,
    entityId: billId,
    userId,
    type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
    payload: {
      kind: bill.kind,
      action: "use_source",
      inboxItemId: row.id,
      oldTotal: total,
      oldVat: signedVat(bill),
      newTotal: recordTotal,
      newVat: recordVat,
    },
  });
  return { kind: "resolved" };
}

/**
 * Replaces a bill's lines with its tax record's, an automatic payment following
 * the total. Refused whole: a total below what a person paid, a closed period.
 */
export async function overwriteBillWithSource(
  db: Db,
  orgId: string,
  flag: { id: string; documentId: string; inboxItemId: string },
  status: DocumentFlagStatus,
  afterLink: AfterLink | undefined,
  context: OverwriteContext,
): Promise<ResolveFlagResult> {
  let outcome: Outcome = { kind: "resolved" };
  await db
    .transaction(async (tx) => {
      outcome = await overwrite(tx, orgId, flag, status, afterLink, context);
      if (outcome.kind !== "resolved") tx.rollback();
    })
    .catch((err: unknown) => {
      if (err instanceof PeriodClosedError) {
        outcome = { kind: "unsupported", reason: "build_period_closed" };
      } else if (err instanceof InvalidContentError) {
        outcome =
          err.code === "total_below_committed"
            ? { kind: "unsupported", reason: "total_below_committed" }
            : { kind: "unsupported" };
      } else if (!(err instanceof TransactionRollbackError)) {
        throw err;
      }
    });
  return outcome;
}
