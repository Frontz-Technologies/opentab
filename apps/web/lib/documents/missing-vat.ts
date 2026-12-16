import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  expenseItems,
  DOCUMENT_FLAG_KIND,
  type InboundDocument,
} from "@opentab/db/schema";
import { lockExpense } from "@/lib/expenses";
import type { Tx } from "./link";
import { allItemsZeroRate } from "./vat-rule";

/**
 * What a fill of one record would write, prepared before the link: the total
 * and VAT it puts on the expense, and the writer that puts them down. `apply`
 * runs the fill's own rules — lock, eligibility, currency, expected total —
 * inside the transaction of the link, and says whether it wrote.
 */
export interface PreparedVatFill {
  total: string;
  taxAmount: string;
  apply: (
    tx: Tx,
    row: InboundDocument,
    expenseId: string,
    /** The user chose the record's values: an edit of the expense does not block. */
    options?: { allowEdited?: boolean },
  ) => Promise<boolean>;
}

/**
 * Runs inside the transaction that links a record to an expense, after the
 * link, with the expense locked. A source that knows the document's own VAT
 * lines uses it to fill in what a draft from another source left out. A
 * source that can say what its fill would write before the link carries a
 * `prepare` for a screening that must know first.
 */
export type AfterLink = ((
  tx: Tx,
  row: InboundDocument,
  expenseId: string,
  /** The user chose the record's values: an edit of the expense does not block. */
  options?: { allowEdited?: boolean },
) => Promise<void>) & {
  /** What a fill of this row would write, or null when it would not fill. */
  prepare?: (row: InboundDocument) => PreparedVatFill | null;
};

/**
 * Locks the expense and tells whether it is in the state that shows the
 * missing-VAT to-do and nobody has touched it: every line at a zero rate, no
 * "no VAT" confirmation, and no edit since it was made (an edit sets
 * `updated_at`, a draft has it equal to `created_at`). Null when the expense
 * is not in the org or is anything else; the lock then stays until the end of
 * the transaction, as it does for a link.
 */
export async function lockExpenseWithMissingVat(
  tx: Tx,
  orgId: string,
  expenseId: string,
  allowEdited = false,
) {
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense) return null;
  if (
    !allowEdited &&
    expense.updatedAt.getTime() !== expense.createdAt.getTime()
  ) {
    return null;
  }
  return (await showsMissingVat(tx, orgId, expenseId)) ? expense : null;
}

/** Every line at a zero rate and no "no VAT" confirmation: the VAT is not stated yet. A read, no lock. */
export async function showsMissingVat(
  q: Pick<Tx, "select">,
  orgId: string,
  expenseId: string,
): Promise<boolean> {
  const rates = await q
    .select({ taxRate: expenseItems.taxRate })
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, expenseId));
  if (!allItemsZeroRate(rates.map((r) => r.taxRate))) return false;
  const [confirmed] = await q
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.expenseId, expenseId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    )
    .limit(1);
  return !confirmed;
}
