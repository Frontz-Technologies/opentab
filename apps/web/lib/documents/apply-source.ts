import { and, eq } from "drizzle-orm";
import {
  expenseItems,
  expenses,
  type InboundDocument,
} from "@opentab/db/schema";
import { lockExpense } from "@/lib/expenses";
import type { Tx } from "./link";
import { scaledTotals } from "./source-overwrite";

const toCents = (value: string) => Math.round(Number(value) * 100);
const fromCents = (cents: number) => (cents / 100).toFixed(2);

/**
 * Scales cent amounts by `factor` so they sum exactly to `target`. The
 * rounding remainder goes on the largest entry.
 */
function scaleToSum(amounts: number[], factor: number, target: number) {
  const scaled = amounts.map((a) => Math.round(a * factor));
  if (scaled.length === 0) return scaled;
  const remainder = target - scaled.reduce((sum, a) => sum + a, 0);
  scaled[amounts.indexOf(Math.max(...amounts))] += remainder;
  return scaled;
}

/**
 * Sets an expense total to the source amount and scales its items and
 * subtotal by the same factor. Item line totals sum exactly to the new total
 * and item VAT amounts sum exactly to the new VAT; the rounding remainder
 * goes on the largest item. Returns false, changing nothing, when the expense
 * is not in the org, has a zero total, or the source currency differs from
 * the expense currency (no conversion is attempted).
 */
export async function applySourceTotal(
  tx: Tx,
  orgId: string,
  expenseId: string,
  doc: Pick<InboundDocument, "amount" | "currency">,
): Promise<boolean> {
  // Locked, so a save of the edit form that runs at the same moment finishes
  // first and this reads the total it saved.
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense || !doc.amount) return false;
  if (doc.currency && doc.currency !== expense.currencyCode) return false;

  const scaled = scaledTotals(expense, doc.amount);
  if (!scaled) return false; // zero total, or the sign would flip
  const { total: amount, factor } = scaled;
  const newTotal = toCents(amount);
  const newTax = toCents(scaled.taxAmount);
  const newSubtotal = toCents(scaled.subtotal);

  await tx
    .update(expenses)
    .set({
      total: amount,
      subtotal: fromCents(newSubtotal),
      taxAmount: fromCents(newTax),
      updatedAt: new Date(),
    })
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));

  const items = await tx
    .select()
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, expenseId));
  const lineTotals = scaleToSum(
    items.map((i) => toCents(i.lineTotal)),
    factor,
    newTotal,
  );
  const taxAmounts = scaleToSum(
    items.map((i) => toCents(i.taxAmount)),
    factor,
    newTax,
  );
  for (const [index, item] of items.entries()) {
    await tx
      .update(expenseItems)
      .set({
        unitPrice: fromCents(Math.round(toCents(item.unitPrice) * factor)),
        taxAmount: fromCents(taxAmounts[index]),
        lineTotal: fromCents(lineTotals[index]),
      })
      .where(eq(expenseItems.id, item.id));
  }
  return true;
}
