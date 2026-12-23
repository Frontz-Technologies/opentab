import { and, eq, inArray, sql } from "drizzle-orm";
import type { AnyColumn } from "drizzle-orm";
import { INBOUND_DOCUMENT_SOURCE, inboundDocuments } from "@opentab/db/schema";
import type { QueryBuilder } from "drizzle-orm/pg-core";

/**
 * myDATA records that state zero booked VAT: the expense's VAT comes from the
 * record, so zero VAT is not missing VAT. A record stating VAT hides nothing.
 * expenseId is the expense id or a column of the outer query.
 */
export function vatStatedBySource(
  executor: Pick<QueryBuilder, "select">,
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
