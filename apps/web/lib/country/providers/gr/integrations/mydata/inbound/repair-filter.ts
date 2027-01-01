// Rows the repair step selects. Cancellation shares it to tell if repair flags
// a row or must flag it now.

import {
  and,
  eq,
  inArray,
  isNull,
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
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { closedPeriodsOn } from "@/lib/books";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";
import { MYDATA_CURRENCY } from "@opentab/country-gr/mydata";
import type { MydataCursor } from "./cursor";
import { isExhausted } from "./cursor-advance";
import {
  buildableCreditTypes,
  expenseInvoiceTypes,
  purchaseInvoiceTypes,
} from "./document-policy";
import type { MydataDirection } from "./mapper";

/** MARKs that failed five times and are left for the user. */
function gaveUpMarks(cursor: MydataCursor): string[] {
  return Object.keys(cursor.attempts).filter((m) => isExhausted(cursor, m));
}

/**
 * Unmatched rows with no target that repair can create: record types only, so
 * intentionally unmatched rows cannot starve a batch; a currency it can build
 * (an issued document becomes an invoice only in euro); no flag of any status;
 * not a failed MARK; not dated in a closed period (those wait there and would
 * crowd out rows that can be stored).
 */
export function repairableRows(
  orgId: string,
  direction: MydataDirection,
  cursor: MydataCursor,
): SQL {
  const received = direction === "received";
  const gaveUp = gaveUpMarks(cursor);
  const typeOf = sql`(${inboxItems.rawPayloadJson} -> 'invoiceHeader' ->> 'invoiceType')`;
  // Only a purchase may state no currency; a sale without one waits for a person.
  const purchaseCurrency = or(
    isNull(inboxItems.currency),
    inArray(inboxItems.currency, [...SUPPORTED_CURRENCY_CODES]),
  );
  const records = and(
    inArray(typeOf, [...expenseInvoiceTypes(), ...buildableCreditTypes()]),
    received ? purchaseCurrency : eq(inboxItems.currency, MYDATA_CURRENCY),
  );
  return and(
    eq(inboxItems.orgId, orgId),
    eq(
      inboxItems.source,
      received
        ? INBOX_ITEM_SOURCE.MYDATA_RECEIVED
        : INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
    ),
    eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
    isNull(inboxItems.documentId),
    received
      ? records
      : or(
          records,
          and(inArray(typeOf, purchaseInvoiceTypes()), purchaseCurrency),
        ),
    notExists(
      new QueryBuilder()
        .select({ one: sql`1` })
        .from(documentFlags)
        .where(
          and(
            eq(documentFlags.orgId, orgId),
            eq(documentFlags.inboxItemId, inboxItems.id),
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
