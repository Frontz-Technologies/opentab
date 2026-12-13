// A mail draft has one 0% line, so a bill that the tax office reports later
// links to an expense that the VAT report misses. When the link is made, this
// gives that expense the lines and VAT the tax office has, as the builder
// would have made them for a new expense. Only what is missing is filled in:
// the total, category, notes and files stay. "Use myDATA values" (`replaceLines`)
// replaces the lines of any expense with the record's own.

import { and, eq, sql } from "drizzle-orm";
import {
  expenseItems,
  expenses,
  INBOUND_DOCUMENT_SOURCE,
} from "@opentab/db/schema";
import { isPurchaseRecord, purchaseNeedsPerson } from "./purchase-record";
import { lockExpenseWithMissingVat, type AfterLink } from "@/lib/documents";
import { lockExpense, replaceExpenseLines } from "@/lib/expenses";
import {
  BuildError,
  payloadAsInvoice,
  receivedExpenseLines,
} from "./received-builder";

/**
 * Runs in the transaction of a link, with the expense locked. Does nothing
 * unless the row is a tax office document and the expense still shows the
 * missing-VAT to-do untouched, in the same currency, and the document's lines
 * add up to the expense's own total. Safe to repeat: once filled, the VAT is
 * no longer missing.
 */
export const fillMissingVat: AfterLink = async (
  tx,
  row,
  expenseId,
  options,
) => {
  // A transmitted purchase is built with the same per-type VAT rules.
  if (
    row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED &&
    !isPurchaseRecord(row)
  ) {
    return;
  }
  if (purchaseNeedsPerson(row)) return;
  const expense = options?.replaceLines
    ? await lockExpense(tx, row.orgId, expenseId)
    : await lockExpenseWithMissingVat(
        tx,
        row.orgId,
        expenseId,
        options?.allowEdited,
      );
  if (!expense) return;
  if (
    row.currency &&
    row.currency.toUpperCase() !== expense.currencyCode.toUpperCase()
  ) {
    return;
  }
  let items;
  try {
    items = receivedExpenseLines(
      row,
      payloadAsInvoice(row.rawPayloadJson),
    ).items;
  } catch (err) {
    if (err instanceof BuildError) return;
    throw err;
  }
  // A supplier credit note is stored negative; its lines are built positive.
  const negative = Number(expense.total) < 0;
  const replaced = await replaceExpenseLines(
    tx,
    row.orgId,
    expenseId,
    items,
    negative ? expense.total.replace("-", "") : expense.total,
  );
  if (replaced && negative) {
    await tx
      .update(expenseItems)
      .set({
        unitPrice: sql`-${expenseItems.unitPrice}`,
        taxAmount: sql`-${expenseItems.taxAmount}`,
        lineTotal: sql`-${expenseItems.lineTotal}`,
      })
      .where(eq(expenseItems.expenseId, expenseId));
    await tx
      .update(expenses)
      .set({
        subtotal: sql`-${expenses.subtotal}`,
        taxAmount: sql`-${expenses.taxAmount}`,
      })
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, row.orgId)));
  }
};
