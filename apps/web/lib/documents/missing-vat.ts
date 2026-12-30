import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  expenseItems,
  DOCUMENT_FLAG_KIND,
  type InboundDocument,
} from "@opentab/db/schema";
import type { ContentInput } from "@/lib/books";
import { lockExpense, type PreparedLineReplacement } from "@/lib/expenses";
import type { Tx } from "./link";
import { allItemsZeroRate } from "./vat-rule";

/**
 * What a fill would write for one record, prepared before the link: total, VAT,
 * and the writer that puts them down.
 */
export interface PreparedVatFill {
  total: string;
  taxAmount: string;
  /** The record's lines as a bill states them, fees and withholding as rows. */
  content: Extract<ContentInput, { mode: "recorded" }>;
  /** The same lines and sums for an expense, positive. */
  replacement: PreparedLineReplacement;
  apply: (tx: Tx, row: InboundDocument, expenseId: string) => Promise<boolean>;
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
      ? Object.assign(
          async (tx: Tx, r: InboundDocument, id: string) => {
            await fill.apply(tx, r, id);
          },
          // A bill takes the same lines through the books.
          { prepare: () => fill },
        )
      : undefined,
  };
}

/**
 * Runs after the link, inside its transaction, with the expense locked.
 * A source that knows the document's VAT lines fills what another source's
 * draft left out; `apply` says whether it wrote. `prepare` says what it would
 * write before the link.
 */
export type AfterLink = ((
  tx: Tx,
  row: InboundDocument,
  expenseId: string,
) => Promise<void>) & {
  /** What a fill of this row would write, or null when it would not fill. */
  prepare?: (row: InboundDocument) => PreparedVatFill | null;
};

/** Only untouched, zero-rate expenses without a no-VAT confirmation take an automatic fill. */
export async function canFillMissingVat(
  q: Pick<Tx, "select">,
  orgId: string,
  expense: { id: string; createdAt: Date; updatedAt: Date },
): Promise<boolean> {
  if (expense.updatedAt.getTime() !== expense.createdAt.getTime()) return false;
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
 * Locks the expense and returns it when `canFillMissingVat` holds; null
 * otherwise. The lock stays until the transaction ends.
 */
export async function lockExpenseWithMissingVat(
  tx: Tx,
  orgId: string,
  expenseId: string,
) {
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense) return null;
  return (await canFillMissingVat(tx, orgId, expense)) ? expense : null;
}
