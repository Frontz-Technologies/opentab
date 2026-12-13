import { and, eq } from "drizzle-orm";
import {
  expenseItems,
  expenses,
  type InboundDocument,
} from "@opentab/db/schema";
import { lockExpense, replaceExpenseLines } from "@/lib/expenses";
import type { RecordLines } from "./missing-vat";
import type { Tx } from "./link";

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
  if (!expense || !doc.amount || Number(expense.total) === 0) return false;
  if (doc.currency && doc.currency !== expense.currencyCode) return false;

  // A supplier credit note is stored negative; the document amount is not.
  const amount =
    Number(expense.total) < 0 ? `-${doc.amount.replace(/^-/, "")}` : doc.amount;
  const factor = Number(amount) / Number(expense.total);
  if (factor < 0) return false; // never flips the sign
  const newTotal = toCents(amount);
  const newSubtotal = Math.round(toCents(expense.subtotal) * factor);
  const newTax = newTotal - newSubtotal;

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

/**
 * Sets an expense to the record's own lines and total, in one step: the lines
 * replace the old ones, nothing is scaled. `lines` are the record's lines (see
 * `RecordLines`), positive; a credit expense gets them negated. Returns false,
 * changing nothing, when the expense is not in the org, the currency differs,
 * the sign differs (a record never flips it), or the lines do not add up to
 * the record's amount.
 */
export async function applySourceLines(
  tx: Tx,
  orgId: string,
  expenseId: string,
  doc: Pick<InboundDocument, "amount" | "currency" | "kind">,
  lines: NonNullable<ReturnType<RecordLines>>,
): Promise<boolean> {
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense || !doc.amount) return false;
  if (doc.currency && doc.currency !== expense.currencyCode) return false;
  const credit = Number(expense.total) < 0;
  if (credit !== (doc.kind === "credit_note")) return false;
  const total = credit ? `-${doc.amount.replace(/^-/, "")}` : doc.amount;
  if (
    !(await replaceExpenseLines(tx, orgId, expenseId, lines, total, { credit }))
  ) {
    return false;
  }
  await tx
    .update(expenses)
    .set({ total, updatedAt: new Date() })
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  return true;
}
