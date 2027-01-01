// Rows the repair step selects. Cancellation shares it to tell if repair flags
// a row or must flag it now.

import {
  and,
  eq,
  isNull,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  documentFlags,
  fiscalPeriods,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { closedPeriodsOn } from "@/lib/books";
import type { MydataCursor } from "./cursor";
import { isExhausted } from "./cursor-advance";
import type { MydataDirection } from "./mapper";

/** MARKs that failed five times and are left for the user. */
function gaveUpMarks(cursor: MydataCursor): string[] {
  return Object.keys(cursor.attempts).filter((m) => isExhausted(cursor, m));
}

/**
 * Rows a sync still has to settle: no card open, not a failed MARK, and not
 * dated in a closed period (those wait there and would crowd out rows that can
 * be stored).
 */
export function repairableRows(
  orgId: string,
  direction: MydataDirection,
  cursor: MydataCursor,
): SQL {
  const gaveUp = gaveUpMarks(cursor);
  return and(
    eq(inboxItems.orgId, orgId),
    eq(
      inboxItems.source,
      direction === "received"
        ? INBOX_ITEM_SOURCE.MYDATA_RECEIVED
        : INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
    ),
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
    gaveUp.length > 0 ? notInArray(inboxItems.externalRef, gaveUp) : undefined,
  ) as SQL;
}

/** True when the repair step will pick this row up on a coming run. */
export async function willBeRepaired(
  db: Db,
  orgId: string,
  direction: MydataDirection,
  cursor: MydataCursor,
  rowId: string,
): Promise<boolean> {
  const [hit] = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.id, rowId),
        eq(inboxItems.orgId, orgId),
        repairableRows(orgId, direction, cursor),
      ),
    )
    .limit(1);
  return !!hit;
}
