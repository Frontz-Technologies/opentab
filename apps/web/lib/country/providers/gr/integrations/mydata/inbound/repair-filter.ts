// Which stored rows the repair step will pick up. One definition, used by the
// repair step to select them and by the cancellation step to know whether the
// repair step will flag a row itself or whether it must be flagged now.

import {
  and,
  eq,
  inArray,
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
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";
import type { MydataCursor } from "./cursor";
import { isExhausted } from "./cursor-advance";
import { expenseInvoiceTypes } from "./document-policy";

/** MARKs that failed five times and are left for the user. */
function gaveUpMarks(cursor: MydataCursor): string[] {
  return Object.keys(cursor.attempts).filter((m) => isExhausted(cursor, m));
}

/**
 * Received rows that are still UNMATCHED with no target and are drafted: not
 * credit notes, only the types that become expenses (so rows that stay
 * unmatched on purpose cannot fill a batch and starve the others), a currency
 * that can be drafted, no flag of any status for a person to deal with, and
 * not a MARK that gave up.
 */
export function repairableRows(orgId: string, cursor: MydataCursor): SQL {
  const gaveUp = gaveUpMarks(cursor);
  return and(
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
    isNull(inboundDocuments.matchedExpenseId),
    isNull(inboundDocuments.matchedInvoiceId),
    ne(inboundDocuments.kind, "credit_note"),
    inArray(
      sql`(${inboundDocuments.rawPayloadJson} -> 'invoiceHeader' ->> 'invoiceType')`,
      expenseInvoiceTypes(),
    ),
    or(
      isNull(inboundDocuments.currency),
      inArray(inboundDocuments.currency, [...SUPPORTED_CURRENCY_CODES]),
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
        repairableRows(orgId, cursor),
      ),
    )
    .limit(1);
  return !!hit;
}
