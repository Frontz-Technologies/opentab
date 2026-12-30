import type { SaleDetail } from "./sale-load";

type CreditLeftFields = Pick<SaleDetail, "credited" | "totals">;
type CreditBlockFields = Pick<
  SaleDetail,
  "issuer" | "status" | "credited" | "totals"
>;

/** Amount strings like "248.00" to whole cents, never with floating point sums. */
function toCents(amount: string): number {
  return Math.round(Number(amount) * 100);
}

/** Whole cents to a two-decimal string, never below zero. */
function centsToString(cents: number): string {
  const safe = Math.max(0, cents);
  return `${Math.floor(safe / 100)}.${String(safe % 100).padStart(2, "0")}`;
}

/** The amount still available to credit, with two decimals, never below zero. */
export function creditLeft(sale: CreditLeftFields): string {
  return centsToString(
    toCents(sale.totals.payableTotal) - toCents(sale.credited),
  );
}

/** Why no credit note can be made from this sale, or null when one can. */
export function creditBlock(
  sale: CreditBlockFields,
): "draft" | "void" | "external" | "full" | null {
  if (sale.issuer === "external") return "external";
  if (sale.status === "draft") return "draft";
  if (sale.status === "void") return "void";
  const payable = toCents(sale.totals.payableTotal);
  const credited = toCents(sale.credited);
  if (payable === 0) return "full";
  if (credited > 0 && payable - credited <= 5) return "full";
  return null;
}
