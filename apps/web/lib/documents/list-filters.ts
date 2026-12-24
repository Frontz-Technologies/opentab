import { and, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  documents,
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import type { ExceptionPeriod } from "./exceptions";
import { sourceDateSql } from "./source-date";
import type { Kind } from "../books/kinds";
import { listedKinds, type ListSide } from "./read-kinds";

/** Issued = sales side (invoices and transmitted records). Received = purchases. */
export type DocumentDirection = "issued" | "received";

export type DocumentFilters = {
  direction?: DocumentDirection;
  period?: ExceptionPeriod;
  /** Kinds read from `document`; default `DOCUMENT_READ_KINDS`. */
  documentKinds?: readonly Kind[];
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

/**
 * One side of the list over `document`, or undefined when no enabled kind
 * belongs there. Soft-deleted rows never show; a void bill is a deleted
 * expense of the old tables, while a void invoice stays like a cancelled one.
 */
export function documentConditions(
  orgId: string,
  side: ListSide,
  { direction, period, documentKinds }: DocumentFilters,
): SQL | undefined {
  const kinds = listedKinds(side, documentKinds);
  if (kinds.length === 0) return undefined;
  const wrongDirection =
    side === "invoice" ? direction === "received" : direction === "issued";
  return and(
    eq(documents.orgId, orgId),
    isNull(documents.deletedAt),
    inArray(documents.kind, kinds),
    side === "expense" ? ne(documents.status, "void") : undefined,
    wrongDirection ? never : undefined,
    period?.from ? gte(documents.issueDate, period.from) : undefined,
    period?.to ? lte(documents.issueDate, period.to) : undefined,
  ) as SQL;
}
