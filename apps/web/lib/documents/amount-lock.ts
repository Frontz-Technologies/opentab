import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import {
  documentFlags,
  documents,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { PURCHASE_KINDS, type Kind } from "@/lib/books";
import { isUuid } from "./ids";

/** The database or a transaction handle: reads inside a transaction must use the latter. */
type Reader = Pick<typeof db, "select">;

/**
 * True when amounts come from a source and must not be edited in the app.
 * Expenses lock via a non-ignored source row unless the link method is
 * `entered`. A target may also be a `document`: a sale locks when issued
 * elsewhere, a purchase when a tax authority's record is linked to it by
 * `document_id`: what was declared is a fact, while a mailed or uploaded file
 * was only read and a person may correct what was read.
 * Every query is scoped to orgId.
 */
export async function isAmountLocked(
  orgId: string,
  target: { expenseId: string } | { invoiceId: string },
  reader: Reader = db,
): Promise<boolean> {
  const id = "invoiceId" in target ? target.invoiceId : target.expenseId;
  if (!isUuid(id)) return false;
  const [doc] = await reader
    .select({ issuer: documents.issuer, kind: documents.kind })
    .from(documents)
    .where(and(eq(documents.id, id), eq(documents.orgId, orgId)));
  if (doc) {
    if (!PURCHASE_KINDS.includes(doc.kind as Kind)) {
      return doc.issuer === "external";
    }
    return (await lockingSource(orgId, id, reader)) !== null;
  }
  if ("invoiceId" in target) return false;
  const [link] = await reader
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.matchedExpenseId, id),
        ne(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        // A draft whose amount was typed by hand is not locked (NULL still locks).
        or(
          isNull(inboundDocuments.linkMethod),
          ne(inboundDocuments.linkMethod, INBOUND_DOCUMENT_LINK_METHOD.ENTERED),
        ),
      ),
    )
    .limit(1);
  return Boolean(link);
}

/** The sources whose records a tax authority holds. */
const TAX_RECORD_SOURCES = [
  INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
  INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
];

/**
 * The tax authority's record that locks a purchase's total: its source, or null.
 * A record only read from a mail or an upload locks nothing, nor does one typed
 * by hand or ignored.
 */
export async function lockingSource(
  orgId: string,
  documentId: string,
  reader: Reader = db,
): Promise<(typeof TAX_RECORD_SOURCES)[number] | null> {
  if (!isUuid(documentId)) return null;
  const [link] = await reader
    .select({ source: inboundDocuments.source })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.documentId, documentId),
        inArray(inboundDocuments.source, TAX_RECORD_SOURCES),
        ne(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        or(
          isNull(inboundDocuments.linkMethod),
          ne(inboundDocuments.linkMethod, INBOUND_DOCUMENT_LINK_METHOD.ENTERED),
        ),
      ),
    )
    .limit(1);
  return TAX_RECORD_SOURCES.find((s) => s === link?.source) ?? null;
}

/**
 * Whether the expense has an open "amount differs" item in To do, the place
 * where a locked amount can be fixed. Reads are scoped to `orgId`.
 */
export async function hasOpenAmountMismatch(
  orgId: string,
  expenseId: string,
  reader: Reader = db,
): Promise<boolean> {
  if (!isUuid(expenseId)) return false;
  const [flag] = await reader
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        or(
          eq(documentFlags.expenseId, expenseId),
          eq(documentFlags.documentId, expenseId),
        ),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    )
    .limit(1);
  return Boolean(flag);
}

/**
 * Whether an expense edit must be refused: the edit changes the gross total
 * or currency of an expense whose amounts come from a linked source record.
 */
export async function isAmountEditBlocked(
  orgId: string,
  expenseId: string,
  existing: { total: string; currencyCode: string },
  next: { total: string; currencyCode: string },
  reader: Reader = db,
): Promise<boolean> {
  return (
    amountsChanged(existing, next) &&
    (await isAmountLocked(orgId, { expenseId }, reader))
  );
}

const cents = (amount: string) => Math.round(Number(amount) * 100);

/**
 * True when the gross total or the currency differs. The VAT split and line
 * items may change freely, so a drafted expense can still get its VAT rate.
 */
export function amountsChanged(
  existing: { total: string; currencyCode: string },
  next: { total: string; currencyCode: string },
): boolean {
  return (
    cents(existing.total) !== cents(next.total) ||
    existing.currencyCode.toUpperCase() !== next.currencyCode.toUpperCase()
  );
}
