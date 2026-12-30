import { and, eq, sql } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  type Document,
  type InboundDocument,
} from "@opentab/db/schema";
import { InvalidContentError, Money, PeriodClosedError } from "@/lib/books";
import { fillBillVat } from "./bill-fill";
import { sameMoney } from "./draft-expense";
import { raiseAmountMismatch } from "./amount-mismatch";
import type { Tx } from "./link";
import type { AfterLink } from "./missing-vat";

/** Whether the record's figure is what the bill owes, before or after withholding. */
function owes(row: InboundDocument, bill: Document, amount: string) {
  const payable = new Money(bill.payableTotal);
  return (
    payable.eq(amount) ||
    payable.eq(new Money(amount).minus(row.withheldAmount ?? 0))
  );
}

const cardsOf = (orgId: string, rowId: string) =>
  and(
    eq(documentFlags.orgId, orgId),
    eq(documentFlags.inboundDocumentId, rowId),
    eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
  );

/** One card per new figure: a figure already asked about is not asked again. */
async function askAbout(
  tx: Tx,
  orgId: string,
  bill: Document,
  row: InboundDocument,
  amount: string,
): Promise<string | null> {
  const [asked] = await tx
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        cardsOf(orgId, row.id),
        sql`${documentFlags.detailJson}->>'documentAmount' = ${amount}`,
      ),
    )
    .limit(1);
  if (asked) return null;
  await tx.delete(documentFlags).where(cardsOf(orgId, row.id));
  const { id } = await raiseAmountMismatch(tx, orgId, {
    expenseId: null,
    documentId: bill.id,
    inboundDocumentId: row.id,
    documentAmount: amount,
    canonicalAmount: bill.payableTotal,
    documentVat: row.bookedVat,
    canonicalVat: bill.vatTotal,
    reason: "source_differs",
  });
  return id;
}

/** The ordinary VAT fill. A bill that cannot take it stays for the to-do list. */
async function fillArrivedVat(
  tx: Tx,
  orgId: string,
  bill: Document,
  row: InboundDocument,
  afterLink: AfterLink | undefined,
) {
  const fill = afterLink?.prepare?.(row);
  if (!fill) return;
  try {
    await fillBillVat(tx, orgId, bill.id, row, fill.replacement);
  } catch (err) {
    if (
      !(err instanceof PeriodClosedError) &&
      !(err instanceof InvalidContentError)
    ) {
      throw err;
    }
  }
}

/**
 * What a new read of a linked record means for its bill, which the caller has
 * locked. An amount is never changed here: a new total is asked on a card, and
 * VAT that arrived runs the ordinary fill. Returns the card raised.
 */
export async function followOnBill(
  tx: Tx,
  orgId: string,
  bill: Document,
  before: InboundDocument,
  row: InboundDocument,
  afterLink: AfterLink | undefined,
): Promise<string | null> {
  const amountChanged = !sameMoney(before.amount, row.amount);
  const vatChanged = !sameMoney(before.bookedVat, row.bookedVat);
  if (!row.amount || row.reviewReason !== null) return null;
  if (!amountChanged && !vatChanged) return null;
  if (owes(row, bill, row.amount)) {
    // A card about another figure says nothing now.
    await tx
      .delete(documentFlags)
      .where(
        and(
          cardsOf(orgId, row.id),
          eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        ),
      );
    if (vatChanged) await fillArrivedVat(tx, orgId, bill, row, afterLink);
    return null;
  }
  return amountChanged ? askAbout(tx, orgId, bill, row, row.amount) : null;
}
