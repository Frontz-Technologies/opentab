import { and, eq, gte, lte, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import type { ExceptionPeriod } from "./exceptions";
import { sourceDateSql } from "./source-date";

/** Issued = sales side (invoices and transmitted records). Received = purchases. */
export type DocumentDirection = "issued" | "received";

export type DocumentFilters = {
  direction?: DocumentDirection;
  period?: ExceptionPeriod;
};

/** A branch that can never match, so the database drops it from the UNION. */
const never = sql`false`;

export function expenseConditions(
  orgId: string,
  { direction, period }: DocumentFilters,
): SQL {
  return and(
    eq(expenses.orgId, orgId),
    direction === "issued" ? never : undefined,
    period?.from ? gte(expenses.expenseDate, period.from) : undefined,
    period?.to ? lte(expenses.expenseDate, period.to) : undefined,
  ) as SQL;
}

export function invoiceConditions(
  orgId: string,
  { direction, period }: DocumentFilters,
): SQL {
  return and(
    eq(invoices.orgId, orgId),
    direction === "received" ? never : undefined,
    period?.from ? gte(invoices.issueDate, period.from) : undefined,
    period?.to ? lte(invoices.issueDate, period.to) : undefined,
  ) as SQL;
}

/** Unlinked source rows: transmitted ones are issued, all others received. */
export function sourceConditions(
  orgId: string,
  { direction, period }: DocumentFilters,
): SQL {
  const transmitted = INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED;
  return and(
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
    direction === "issued"
      ? eq(inboundDocuments.source, transmitted)
      : direction === "received"
        ? ne(inboundDocuments.source, transmitted)
        : undefined,
    period?.from ? gte(sourceDateSql, period.from) : undefined,
    period?.to ? lte(sourceDateSql, period.to) : undefined,
  ) as SQL;
}
