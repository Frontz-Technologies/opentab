import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { AnyColumn } from "drizzle-orm";
import { inboundDocuments } from "@opentab/db/schema";
import type { db } from "@/lib/db";

/**
 * Rows of the tax-office records linked to an expense that state the VAT it
 * books (`bookedVat`, zero included). An expense with such a record has its
 * VAT from the record, so a zero rate on it is no sign of VAT left out: the
 * same test decides what the missing-VAT list shows and what "confirm no VAT"
 * accepts. `expenseId` is the expense id or a column of the outer query.
 */
export function vatStatedBySource(
  executor: Pick<typeof db, "select">,
  orgId: string,
  expenseId: string | AnyColumn,
) {
  return executor
    .select({ one: sql`1` })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.matchedExpenseId, expenseId),
        isNotNull(inboundDocuments.bookedVat),
      ),
    );
}
