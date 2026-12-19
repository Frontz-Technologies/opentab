import { sql } from "drizzle-orm";
import { invoices, INVOICE_STATUS } from "@/lib/entities";

// Shared local payment-state writes for marking an invoice paid, used by the
// single and bulk actions. Nothing here reaches a tax system.

/** Columns set on an invoice when it is marked as paid. */
export function paidColumns(now: Date) {
  return {
    status: INVOICE_STATUS.PAID,
    // Everything is paid, including any part that was withheld.
    amountPaid: sql`${invoices.total}`,
    balance: "0.00",
    paidAt: now,
    updatedAt: now,
  };
}

/** Payload of the `invoice.paid` activity row. */
export function paidActivityPayload(invoice: {
  status: number;
  total: string;
  currencyCode: string;
}) {
  return {
    from: invoice.status,
    to: INVOICE_STATUS.PAID,
    amount: invoice.total,
    currency: invoice.currencyCode,
  };
}
