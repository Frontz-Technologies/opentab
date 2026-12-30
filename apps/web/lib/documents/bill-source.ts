import { and, eq, TransactionRollbackError } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  type Document,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { recordActivityInTx } from "@/lib/activities";
import {
  InvalidContentError,
  lockBillPayments,
  Money,
  PeriodClosedError,
} from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import type { OverwriteContext } from "./apply-source";
import { recordedContent, writeBillContent } from "./bill-fill";
import { signedBillTotal } from "./bill-total";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import type { ResolveFlagResult } from "./flags";
import { linkDocumentToBill, lockBill, type Tx } from "./link";
import type { AfterLink, PreparedVatFill } from "./missing-vat";
import { isTransmittedPurchase } from "./purchase";
import { SOURCE_RECORD_KIND } from "./types";

const signedVat = (bill: Pick<Document, "kind" | "vatTotal">) =>
  bill.kind === "supplier_credit" ? `-${bill.vatTotal}` : bill.vatTotal;

const same = (a: string, b: string) => new Money(a).eq(b);

/** Whether the tax record's lines can replace the bill's: its kind, currency and amounts. */
function fits(
  row: InboundDocument,
  bill: Document,
  fill: PreparedVatFill | null | undefined,
): fill is PreparedVatFill {
  const fromTaxOffice =
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED ||
    isTransmittedPurchase(row);
  return (
    !!fill &&
    fromTaxOffice &&
    !!row.amount &&
    row.reviewReason === null &&
    (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) ===
      (bill.kind === "supplier_credit") &&
    (!row.currency || row.currency.toUpperCase() === bill.currencyCode) &&
    same(fill.replacement.total, row.amount) &&
    bookedVatAgrees(row, { taxAmount: fill.replacement.taxAmount })
  );
}

/** The record, locked after the bill, as every writer of the pair does. */
async function lockRow(tx: Tx, orgId: string, id: string) {
  const [row] = await tx
    .select()
    .from(inboundDocuments)
    .where(and(eq(inboundDocuments.id, id), eq(inboundDocuments.orgId, orgId)))
    .for("update");
  return row;
}

type Outcome = ResolveFlagResult;

/** The write of "Use myDATA values" on a bill; a result other than `resolved` rolls it back. */
async function overwrite(
  tx: Tx,
  orgId: string,
  flag: { id: string; documentId: string; inboundDocumentId: string },
  status: string,
  afterLink: AfterLink | undefined,
  { userId, expected }: OverwriteContext,
): Promise<Outcome> {
  const billId = flag.documentId;
  await lockBillPayments(tx, orgId, billId);
  const bill = await lockBill(tx, orgId, billId);
  const row = bill && (await lockRow(tx, orgId, flag.inboundDocumentId));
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
  const fill = afterLink?.prepare?.(row);
  if (!fits(row, bill, fill)) return { kind: "unsupported" };
  const sign = bill.kind === "supplier_credit" ? -1 : 1;
  const recordTotal = new Money(fill.replacement.total).times(sign).toFixed(2);
  const recordVat = new Money(fill.replacement.taxAmount)
    .times(sign)
    .toFixed(2);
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
      INBOUND_DOCUMENT_LINK_METHOD.MANUAL,
    ))
  ) {
    return { kind: "not_found" };
  }
  await writeBillContent(tx, orgId, bill, recordedContent(fill.replacement));
  await recordActivityInTx(tx, {
    orgId,
    entityType: ENTITY_TYPE.DOCUMENT,
    entityId: billId,
    userId,
    type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
    payload: {
      kind: bill.kind,
      action: "use_source",
      inboundDocumentId: row.id,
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
  flag: { id: string; documentId: string; inboundDocumentId: string },
  status: string,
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
