import type { InboundDocument } from "@opentab/db/schema";
import {
  draftItemsTotals,
  negateAmount,
  type DraftLineInput,
} from "@/lib/expenses";

/** The lines and signed total "Use myDATA values" gives an expense. */
export interface SourceValues {
  items: DraftLineInput[];
  total: string;
  /** The VAT of the lines, signed like `total`. */
  taxAmount: string;
  credit: boolean;
}

/**
 * The record's own lines, from the country module (loaded on demand because
 * lib/country imports this module back). Null when the record gives none the
 * expense can be built from: not a tax office record, one that needs a person,
 * or lines that do not add up to its own totals.
 */
export async function sourceRecordLines(
  row: InboundDocument,
): Promise<DraftLineInput[] | null> {
  return (await import("@/lib/country")).recordLines(row);
}

/**
 * What "Use myDATA values" would write to this expense, or null when it would
 * be refused: the currency differs, the sign differs (a record never flips
 * it), or the lines do not add up to the record's amount. The one check for
 * the button and for the action.
 */
export function sourceValuesFor(
  doc: Pick<InboundDocument, "amount" | "currency" | "kind">,
  expense: { currencyCode: string; total: string },
  items: DraftLineInput[],
): SourceValues | null {
  if (!doc.amount) return null;
  if (doc.currency && doc.currency !== expense.currencyCode) return null;
  const credit = Number(expense.total) < 0;
  if (credit !== (doc.kind === "credit_note")) return null;
  const amount = doc.amount.replace(/^-/, "");
  const sums = draftItemsTotals(items);
  if (sums.total !== Number(amount).toFixed(2)) return null;
  const sign = (value: string) => (credit ? negateAmount(value) : value);
  return {
    items,
    total: sign(amount),
    taxAmount: sign(sums.taxAmount),
    credit,
  };
}
