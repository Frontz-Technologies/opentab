import { asc, eq } from "drizzle-orm";
import {
  activities,
  expenseItems,
  type InboundDocument,
} from "@opentab/db/schema";
import {
  ACTIVITY_TYPE,
  ENTITY_TYPE,
  type ExpenseLinesReplacedPayload,
} from "@/lib/entities";
import {
  lockExpense,
  replaceExpenseLines,
  type DraftLineInput,
} from "@/lib/expenses";
import { sourceValuesFor } from "./source-values";
import type { Tx } from "./link";

/**
 * Sets an expense to the record's own lines and total, in one step: the lines
 * replace the old ones, nothing is scaled. `lines` are the record's lines (see
 * `sourceRecordLines`), positive; a credit expense gets them negated. The same
 * transaction writes one `activities` row with the old lines, subtotal, VAT
 * and total, whether they included tax, and the record's id (see
 * `expenseLinesReplacedPayloadSchema`), so the typed values can be read back. Returns
 * false, writing nothing, when the expense is not in the org or
 * `sourceValuesFor` refuses it. `userId` is the person who chose it.
 */
export async function applySourceLines(
  tx: Tx,
  orgId: string,
  expenseId: string,
  doc: Pick<InboundDocument, "id" | "amount" | "currency" | "kind">,
  lines: DraftLineInput[],
  userId: string | null,
): Promise<boolean> {
  // Locked, so a save of the edit form that runs at the same moment finishes
  // first and this reads the total it saved.
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense) return false;
  const values = sourceValuesFor(doc, expense, lines);
  if (!values) return false;
  const old = await tx
    .select()
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, expenseId))
    .orderBy(asc(expenseItems.sortOrder));
  const replaced = await replaceExpenseLines(
    tx,
    orgId,
    expenseId,
    values.items,
    values.total,
    { credit: values.credit, setTotal: true },
  );
  if (!replaced) return false;
  const payload: ExpenseLinesReplacedPayload = {
    inboundDocumentId: doc.id,
    oldSubtotal: expense.subtotal,
    oldVat: expense.taxAmount,
    oldTotal: expense.total,
    oldUsesInclusiveTax: expense.usesInclusiveTax,
    oldLines: old.map((i) => ({
      name: i.name,
      description: i.description,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      taxRate: i.taxRate,
      taxAmount: i.taxAmount,
      lineTotal: i.lineTotal,
    })),
  };
  await tx.insert(activities).values({
    orgId,
    entityType: ENTITY_TYPE.EXPENSE,
    entityId: expenseId,
    userId,
    type: ACTIVITY_TYPE.EXPENSE_LINES_REPLACED,
    isSystem: userId === null,
    payload,
  });
  return true;
}
