import type { Document } from "@opentab/db/schema";
import { Money } from "@/lib/books";

type BillTotals = Pick<Document, "kind" | "payableTotal" | "withholdingTotal">;

/**
 * What the supplier's paper states: the payable amount plus what the buyer
 * withholds. A record and an expense carry this figure, so a bill is compared
 * and shown by it. Unsigned, two decimals.
 */
export const billGross = (
  d: Pick<BillTotals, "payableTotal" | "withholdingTotal">,
) => new Money(d.payableTotal).plus(d.withholdingTotal).toFixed(2);

/** `billGross` with the sign of its kind: a supplier credit is negative, zero is never "-0.00". */
export function signedBillTotal(d: BillTotals): string {
  const gross = billGross(d);
  return d.kind === "supplier_credit" && !new Money(gross).isZero()
    ? `-${gross}`
    : gross;
}
