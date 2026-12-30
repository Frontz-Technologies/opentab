import { and, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  documents,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import type { ExceptionPeriod } from "./exceptions";
import { sourceDateSql } from "./source-date";
import { PURCHASE_KINDS } from "@/lib/books";

/** The side of the list a `document` row lands on: sales (`invoice`) or purchases (`expense`). */
export type ListSide = "expense" | "invoice";

/** Sale kinds the documents list shows. Credit and debit notes have their own list. */
const LISTED_KINDS = {
  invoice: ["invoice"],
  expense: [...PURCHASE_KINDS],
};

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

/**
 * One side of the list over `document`. Soft-deleted rows never show; a void
 * bill is a deleted expense, while a void invoice stays like a cancelled one.
 */
export function documentConditions(
  orgId: string,
  side: ListSide,
  { direction, period }: DocumentFilters,
): SQL {
  const wrongDirection =
    side === "invoice" ? direction === "received" : direction === "issued";
  return and(
    eq(documents.orgId, orgId),
    isNull(documents.deletedAt),
    inArray(documents.kind, LISTED_KINDS[side]),
    side === "expense" ? ne(documents.status, "void") : undefined,
    wrongDirection ? never : undefined,
    period?.from ? gte(documents.issueDate, period.from) : undefined,
    period?.to ? lte(documents.issueDate, period.to) : undefined,
  ) as SQL;
}
