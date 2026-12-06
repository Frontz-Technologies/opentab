import { and, eq, sql } from "drizzle-orm";
import {
  expenseItems,
  expenses,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Tx } from "./link";

/**
 * Sets an expense total to the source amount and scales its items and
 * subtotal by the same factor, so the expense still equals the sum of its
 * items. Returns false, changing nothing, when the expense is not in the org,
 * has a zero total, or the source currency differs from the expense currency
 * (no conversion is attempted).
 */
export async function applySourceTotal(
  tx: Tx,
  orgId: string,
  expenseId: string,
  doc: Pick<InboundDocument, "amount" | "currency">,
): Promise<boolean> {
  const [expense] = await tx
    .select({
      total: expenses.total,
      subtotal: expenses.subtotal,
      currencyCode: expenses.currencyCode,
    })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  if (!expense || !doc.amount || Number(expense.total) === 0) return false;
  if (doc.currency && doc.currency !== expense.currencyCode) return false;

  const factor = Number(doc.amount) / Number(expense.total);
  const subtotal = (Number(expense.subtotal) * factor).toFixed(2);
  await tx
    .update(expenses)
    .set({
      total: doc.amount,
      subtotal,
      taxAmount: sql`${doc.amount}::numeric - ${subtotal}::numeric`,
      updatedAt: new Date(),
    })
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  await tx
    .update(expenseItems)
    .set({
      unitPrice: sql`round(${expenseItems.unitPrice} * ${factor}, 2)`,
      taxAmount: sql`round(${expenseItems.taxAmount} * ${factor}, 2)`,
      lineTotal: sql`round(${expenseItems.lineTotal} * ${factor}, 2)`,
    })
    .where(eq(expenseItems.expenseId, expenseId));
  return true;
}
