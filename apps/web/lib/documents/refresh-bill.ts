import { and, eq, sql } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  type Document,
  type InboundDocument,
} from "@opentab/db/schema";
import { Money } from "@/lib/books";
import { tryFillBillVat } from "./bill-fill";
import { sameMoney } from "./draft-expense";
import { raiseAmountMismatch } from "./amount-mismatch";
import type { Tx } from "./link";
import type { AfterLink } from "./missing-vat";
import type { Difference } from "./reconcile-types";

/**
 * Whether the record's figure is what the bill owes, before or after
 * withholding. When the withheld tax changed, only the figure less it is.
 */
function owes(
  row: InboundDocument,
  bill: Document,
  amount: string,
  withheldChanged: boolean,
) {
  const payable = new Money(bill.payableTotal);
  return (
    (!withheldChanged && payable.eq(amount)) ||
    payable.eq(new Money(amount).minus(row.withheldAmount ?? 0))
  );
}

const cardsOf = (orgId: string, rowId: string) =>
  and(
    eq(documentFlags.orgId, orgId),
    eq(documentFlags.inboundDocumentId, rowId),
    eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
  );

/**
 * What is owed and withheld, the bill's against the record's: the gross figures
 * of the two can agree while these do not. None when neither withholds.
 */
function withheldDifferences(
  row: InboundDocument,
  bill: Document,
  amount: string,
): Difference[] | undefined {
  const theirs = new Money(row.withheldAmount ?? "0");
  if (theirs.isZero() && new Money(bill.withholdingTotal).isZero()) return;
  return [
    {
      field: "owed",
      ours: bill.payableTotal,
      theirs: new Money(amount).minus(theirs).toFixed(2),
    },
    {
      field: "withheld",
      ours: bill.withholdingTotal,
      theirs: theirs.toFixed(2),
    },
  ];
}

/**
 * One card per new figure: a figure already asked about is not asked again.
 * `again`: what is owed of that figure changed, so an old answer says nothing.
 */
async function askAbout(
  tx: Tx,
  orgId: string,
  bill: Document,
  row: InboundDocument,
  amount: string,
  again: boolean,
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
  if (asked && !again) return null;
  await tx.delete(documentFlags).where(cardsOf(orgId, row.id));
  const { id } = await raiseAmountMismatch(tx, orgId, {
    expenseId: null,
    documentId: bill.id,
    inboundDocumentId: row.id,
    documentAmount: amount,
    canonicalAmount: bill.payableTotal,
    documentVat: row.bookedVat,
    canonicalVat: bill.vatTotal,
    differences: withheldDifferences(row, bill, amount),
    reason: "source_differs",
  });
  return id;
}

/**
 * What a new read of a linked record means for its bill, which the caller has
 * locked. An amount is never changed here: a new total or withheld tax is asked
 * on a card, and VAT that arrived runs the ordinary fill (a bill that cannot
 * take it stays for the to-do list). Returns the card raised.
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
  // Absent and "0.00" both mean that nothing is withheld.
  const withheldChanged = !sameMoney(
    before.withheldAmount ?? "0",
    row.withheldAmount ?? "0",
  );
  if (!row.amount || row.reviewReason !== null) return null;
  const owedChanged = amountChanged || withheldChanged;
  if (!owedChanged && !vatChanged) return null;
  if (owes(row, bill, row.amount, withheldChanged)) {
    // A card about another figure says nothing now.
    await tx
      .delete(documentFlags)
      .where(
        and(
          cardsOf(orgId, row.id),
          eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        ),
      );
    const fill = vatChanged ? afterLink?.prepare?.(row) : null;
    if (fill) {
      await tryFillBillVat(tx, orgId, bill.id, row, fill.replacement);
    }
    return null;
  }
  if (!owedChanged) return null;
  return askAbout(tx, orgId, bill, row, row.amount, withheldChanged);
}
