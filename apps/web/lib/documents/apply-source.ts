import type { InboundDocument } from "@opentab/db/schema";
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
 * `sourceRecordLines`), positive; a credit expense gets them negated. Returns
 * false, changing nothing, when the expense is not in the org or
 * `sourceValuesFor` refuses it.
 */
export async function applySourceLines(
  tx: Tx,
  orgId: string,
  expenseId: string,
  doc: Pick<InboundDocument, "amount" | "currency" | "kind">,
  lines: DraftLineInput[],
): Promise<boolean> {
  // Locked, so a save of the edit form that runs at the same moment finishes
  // first and this reads the total it saved.
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense) return false;
  const values = sourceValuesFor(doc, expense, lines);
  if (!values) return false;
  return replaceExpenseLines(tx, orgId, expenseId, values.items, values.total, {
    credit: values.credit,
    setTotal: true,
  });
}
