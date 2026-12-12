// Which stored rows the repair step will pick up. One definition, used by the
// repair step to select them and by the cancellation step to know whether the
// repair step will flag a row itself or whether it must be flagged now.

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
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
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
 * Rows of this direction that are still UNMATCHED with no target and are
 * created: only the types that become records (so rows that
 * stay unmatched on purpose cannot fill a batch and starve the others), a
 * currency that can be created (an issued document only becomes an invoice in
 * euro; a purchase of the business is built like a received document), no flag of any status for a person to deal with, and not a MARK that
 * gave up.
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
