import { and, eq, inArray, sql } from "drizzle-orm";
import type { AnyColumn } from "drizzle-orm";
import { INBOUND_DOCUMENT_SOURCE, inboundDocuments } from "@opentab/db/schema";
import type { db } from "@/lib/db";

/**
 * Rows of the myDATA tax-office records linked to an expense that state it books no
 * VAT (`bookedVat` is zero in cents). An expense with such a record has its VAT
 * from the record, so zero VAT on it is no sign of VAT left out: the same test
 * decides what the missing-VAT list shows and what "confirm no VAT" accepts. A
 * record that states VAT hides nothing, so an edit to 0% after it still shows.
 * `expenseId` is the expense id or a column of the outer query.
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
        inArray(inboundDocuments.source, [
          INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
          INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
        ]),
        sql`round(${inboundDocuments.bookedVat} * 100) = 0`,
      ),
    );
}
