import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { openBalance } from "@/lib/reports/sql";
import { invoices, UNPAID_INVOICE_STATUSES } from "@opentab/db/schema";

/**
 * Rows of one organisation that `isInvoiceOverdue` accepts on `today`
 * (YYYY-MM-DD): unpaid status, open balance (after credit notes) above zero, due before today.
 */
export function overdueWhere(orgId: string, today: string) {
  return and(
    eq(invoices.orgId, orgId),
    inArray(invoices.status, [...UNPAID_INVOICE_STATUSES]),
    sql`${openBalance("invoice")} > 0`,
    lt(invoices.dueDate, today),
  );
}
