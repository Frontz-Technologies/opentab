import { Money, ROUNDING_TOLERANCE } from "@/lib/books/client";
import type { SaleDetail } from "./sale-load";

type CreditLeftFields = Pick<SaleDetail, "credited" | "totals">;
type CreditBlockFields = Pick<
  SaleDetail,
  "issuer" | "status" | "credited" | "totals"
>;

/** The amount still available to credit, with two decimals, never below zero. */
export function creditLeft(sale: CreditLeftFields): string {
  return Money.max(
    new Money(sale.totals.payableTotal).minus(sale.credited),
    0,
  ).toFixed(2);
}

/** Why no credit note can be made from this sale, or null when one can. */
export function creditBlock(
  sale: CreditBlockFields,
): "draft" | "void" | "external" | "full" | null {
  if (sale.issuer === "external") return "external";
  if (sale.status === "draft") return "draft";
  if (sale.status === "void") return "void";
  const payable = new Money(sale.totals.payableTotal);
  const credited = new Money(sale.credited);
  if (payable.isZero()) return "full";
  if (credited.gt(0) && payable.minus(credited).lte(ROUNDING_TOLERANCE)) {
    return "full";
  }
  return null;
}
