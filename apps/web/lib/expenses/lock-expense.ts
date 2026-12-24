import { and, eq } from "drizzle-orm";
import { expenses } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

export type ExpenseTx = Db;

/**
 * Locks the expense row until the transaction ends. Every write to an expense,
 * its lines or a linked source record takes it first, so writers run one after
 * the other. Writers holding more locks take them in order: document (expense
 * or invoice), inbound_documents, then flags. Null when not in orgId.
 * expenseId must be a UUID. Needs an open transaction: outside one the lock
 * ends with the statement.
 */
export async function lockExpense(
  tx: ExpenseTx,
  orgId: string,
  expenseId: string,
) {
  const [row] = await tx
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)))
    .for("update");
  return row ?? null;
}
