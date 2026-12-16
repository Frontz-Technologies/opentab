import { and, eq, inArray } from "drizzle-orm";
import {
  documentFlags,
  expenseItems,
  expenses,
  DOCUMENT_FLAG_KIND,
  type InboundDocument,
} from "@opentab/db/schema";
import { lockExpense, type PreparedLineReplacement } from "@/lib/expenses";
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
  /** The lines and sums of the record, positive: what "Use myDATA values" writes. */
  replacement: PreparedLineReplacement;
  apply: (
    tx: Tx,
    row: InboundDocument,
    expenseId: string,
    /** The user chose the record's values: an edit of the expense does not block. */
    options?: { allowEdited?: boolean },
  ) => Promise<boolean>;
}

/** Keep the proposal used for screening paired with the callback that writes it. */
export function prepareSlot(
  afterLink: AfterLink | undefined,
  row: InboundDocument,
): { fill: PreparedVatFill | null; slot: AfterLink | undefined } {
  if (!afterLink) return { fill: null, slot: undefined };
  if (!afterLink.prepare) return { fill: null, slot: afterLink };
  const fill = afterLink.prepare(row);
  return {
    fill,
    slot: fill
      ? async (tx, r, id, o) => {
          await fill.apply(tx, r, id, o);
        }
      : undefined,
  };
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

/** Only untouched, zero-rate expenses without a no-VAT confirmation take an automatic fill. */
export async function canFillMissingVat(
  q: Pick<Tx, "select">,
  orgId: string,
  expense: { id: string; createdAt: Date; updatedAt: Date },
  allowEdited = false,
): Promise<boolean> {
  if (
    !allowEdited &&
    expense.updatedAt.getTime() !== expense.createdAt.getTime()
  ) {
    return false;
  }
  const rates = await q
    .select({ taxRate: expenseItems.taxRate })
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, expense.id));
  if (!allItemsZeroRate(rates.map((r) => r.taxRate))) return false;
  const [confirmed] = await q
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.expenseId, expense.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    )
    .limit(1);
  return !confirmed;
}

/**
 * The ids, among `expenseIds`, that `canFillMissingVat` accepts with
 * `allowEdited`, found in two queries however many there are (the list page
 * must not ask per row). Both queries are scoped to `orgId`.
 */
export async function expensesTakingFill(
  q: Pick<Tx, "select">,
  orgId: string,
  expenseIds: string[],
): Promise<Set<string>> {
  if (expenseIds.length === 0) return new Set();
  const items = await q
    .select({
      expenseId: expenseItems.expenseId,
      taxRate: expenseItems.taxRate,
    })
    .from(expenseItems)
    .innerJoin(expenses, eq(expenses.id, expenseItems.expenseId))
    .where(
      and(
        eq(expenses.orgId, orgId),
        inArray(expenseItems.expenseId, expenseIds),
      ),
    );
  const ratesByExpense = new Map<string, string[]>();
  for (const id of expenseIds) ratesByExpense.set(id, []);
  for (const item of items)
    ratesByExpense.get(item.expenseId)?.push(item.taxRate);
  const flags = await q
    .select({ expenseId: documentFlags.expenseId })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
        inArray(documentFlags.expenseId, expenseIds),
      ),
    );
  const confirmed = new Set(flags.map((f) => f.expenseId));
  return new Set(
    expenseIds.filter(
      (id) =>
        !confirmed.has(id) && allItemsZeroRate(ratesByExpense.get(id) ?? []),
    ),
  );
}

/**
 * Locks the expense and returns it when `canFillMissingVat` holds. Null when
 * the expense is not in the org or is anything else; the lock then stays until
 * the end of the transaction, as it does for a link.
 */
export async function lockExpenseWithMissingVat(
  tx: Tx,
  orgId: string,
  expenseId: string,
  allowEdited = false,
) {
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense) return null;
  return (await canFillMissingVat(tx, orgId, expense, allowEdited))
    ? expense
    : null;
}
