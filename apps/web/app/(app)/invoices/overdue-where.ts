import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { invoices, UNPAID_INVOICE_STATUSES } from "@opentab/db/schema";

/**
 * Rows of one organisation that `isInvoiceOverdue` accepts on `today`
 * (YYYY-MM-DD): unpaid status, balance above zero, due before today.
 */
export function overdueWhere(orgId: string, today: string) {
  return and(
    eq(invoices.orgId, orgId),
    inArray(invoices.status, [...UNPAID_INVOICE_STATUSES]),
    sql`${invoices.balance}::numeric > 0`,
    lt(invoices.dueDate, today),
  );
}
