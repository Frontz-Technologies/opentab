// What the reading of a synced sale needs: the key of a MARK, dates, paid on the spot.

import type { InboxItemSource } from "@opentab/db/schema";
import { createHash } from "node:crypto";
import { documentPolicy, paidByCashOrCard } from "./document-policy";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";

/** One key per organisation, source and MARK. */
export function invoiceIdempotencyKey(
  orgId: string,
  source: InboxItemSource,
  mark: string,
  label = "mydata-invoice",
): string {
  return createHash("sha256")
    .update(`${orgId}\n${label}\n${source}\n${mark}`)
    .digest("hex");
}

export const plusDays = (isoDate: string, days: number) =>
  new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** Retail receipts and cash or card sales are paid on the spot. */
export function isPaidOnSpot(invoice: ParsedInvoice): boolean {
  return (
    documentPolicy(invoice.invoiceHeader.invoiceType, "issued").paidOnSpot ||
    paidByCashOrCard((invoice.paymentMethods ?? []).map((p) => p.type))
  );
}
