import {
  and,
  eq,
  isNull,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import {
  documentFlags,
  fiscalPeriods,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { closedPeriodsOn } from "@/lib/books";

/**
 * Rows a later run can still settle: no card open, and not dated in a closed
 * period (those wait there and would crowd out rows that can be stored).
 */
export const settleableRows = (orgId: string) =>
  and(
    eq(inboxItems.orgId, orgId),
    eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
    isNull(inboxItems.documentId),
    eq(inboxItems.toBeSettled, true),
    // Only a person can name who is owed, or fix an amount.
    or(
      isNull(inboxItems.buildFailure),
      notInArray(inboxItems.buildFailure, [
        "supplier_required",
        "too_many_decimals",
      ]),
    ),
    notExists(
      new QueryBuilder()
        .select({ one: sql`1` })
        .from(documentFlags)
        .where(
          and(
            eq(documentFlags.orgId, orgId),
            eq(documentFlags.inboxItemId, inboxItems.id),
            eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
            ne(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
          ),
        ),
    ),
    notExists(
      new QueryBuilder()
        .select({ one: sql`1` })
        .from(fiscalPeriods)
        .where(closedPeriodsOn(orgId, inboxItems.issueDate)),
    ),
  )!;
