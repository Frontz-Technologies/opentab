import { and, eq } from "drizzle-orm";
import { expenses } from "@opentab/db/schema";
import { db } from "@/lib/db";

export type ExpenseTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Reads an expense of `orgId` and holds a row lock on it until the
 * transaction ends. Everything that changes an expense or its lines, or that
 * links a source record to it, takes this lock first, so two writers run one
 * after the other and the second one reads what the first one saved. A writer
 * that holds more takes the locks in one order: the document (expense or
 * invoice, by id), then its records (`inbound_documents`, by id), then the
 * flags. Returns
 * null when the expense is not in the org. `expenseId` must be a UUID.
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
