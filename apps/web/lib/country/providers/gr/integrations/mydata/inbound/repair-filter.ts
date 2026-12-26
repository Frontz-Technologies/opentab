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
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { closedPeriodsOn } from "@/lib/books";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";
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
  const typeOf = sql`(${inboundDocuments.rawPayloadJson} -> 'invoiceHeader' ->> 'invoiceType')`;
  const currencyIn = (codes: string[]) =>
    or(
      isNull(inboundDocuments.currency),
      inArray(inboundDocuments.currency, codes),
    );
  const records = and(
    inArray(typeOf, [...expenseInvoiceTypes(), ...buildableCreditTypes()]),
    currencyIn(received ? [...SUPPORTED_CURRENCY_CODES] : ["EUR"]),
  );
  return and(
    eq(inboundDocuments.orgId, orgId),
    eq(
      inboundDocuments.source,
      received
        ? INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED
        : INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
    ),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
    isNull(inboundDocuments.matchedExpenseId),
    isNull(inboundDocuments.matchedInvoiceId),
    isNull(inboundDocuments.matchedCreditNoteId),
    isNull(inboundDocuments.documentId),
    received
      ? records
      : or(
          records,
          and(
            inArray(typeOf, purchaseInvoiceTypes()),
            currencyIn([...SUPPORTED_CURRENCY_CODES]),
          ),
        ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(documentFlags)
        .where(
          and(
            eq(documentFlags.orgId, orgId),
            eq(documentFlags.inboundDocumentId, inboundDocuments.id),
          ),
        ),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(fiscalPeriods)
        .where(closedPeriodsOn(orgId, inboundDocuments.issueDate)),
    ),
    gaveUp.length > 0
      ? notInArray(inboundDocuments.externalRef, gaveUp)
      : undefined,
  ) as SQL;
}

/** True when the repair step will pick this row up on a coming run. */
export async function willBeRepaired(
  orgId: string,
  direction: MydataDirection,
  cursor: MydataCursor,
  rowId: string,
): Promise<boolean> {
  const [hit] = await db
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, rowId),
        eq(inboundDocuments.orgId, orgId),
        repairableRows(orgId, direction, cursor),
      ),
    )
    .limit(1);
  return !!hit;
}
