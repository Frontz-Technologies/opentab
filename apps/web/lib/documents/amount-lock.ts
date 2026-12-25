import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import {
  documentFlags,
  documents,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { PURCHASE_KINDS, type Kind } from "@/lib/books";
import { isUuid } from "./ids";
import { DOCUMENT_READ_KINDS } from "./read-kinds";

/** The database or a transaction handle: reads inside a transaction must use the latter. */
type Reader = Pick<typeof db, "select">;

/**
 * True when amounts come from a source and must not be edited in the app.
 * Expenses lock via a non-ignored source row unless the link method is
 * `entered`. Invoices lock when origin = external. A target id may also be a
 * `document` of a kind in `documentKinds`: a sale locks when issued elsewhere,
 * a purchase when a source row is linked to it by `document_id`. Every query is
 * scoped to orgId.
 */
export async function isAmountLocked(
  orgId: string,
  target: { expenseId: string } | { invoiceId: string },
  reader: Reader = db,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<boolean> {
  const id = "invoiceId" in target ? target.invoiceId : target.expenseId;
  if (documentKinds.length > 0 && isUuid(id)) {
    const [doc] = await reader
      .select({ issuer: documents.issuer, kind: documents.kind })
      .from(documents)
      .where(
        and(
          eq(documents.id, id),
          eq(documents.orgId, orgId),
          inArray(documents.kind, [...documentKinds]),
        ),
      );
    if (doc) {
      if (!PURCHASE_KINDS.includes(doc.kind as Kind)) {
        return doc.issuer === "external";
      }
      return hasLinkedSource(orgId, id, reader);
    }
  }
  if ("invoiceId" in target) {
    if (!isUuid(target.invoiceId)) return false;
    const [invoice] = await reader
      .select({ origin: invoices.origin })
      .from(invoices)
      .where(and(eq(invoices.id, target.invoiceId), eq(invoices.orgId, orgId)));
    return invoice?.origin === "external";
  }
  if (!isUuid(target.expenseId)) return false;
  const [link] = await reader
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.matchedExpenseId, target.expenseId),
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

/** True when a source row that is not ignored and not typed by hand is linked to the document. */
async function hasLinkedSource(
  orgId: string,
  documentId: string,
  reader: Reader,
): Promise<boolean> {
  const [link] = await reader
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.documentId, documentId),
        ne(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        or(
          isNull(inboundDocuments.linkMethod),
          ne(inboundDocuments.linkMethod, INBOUND_DOCUMENT_LINK_METHOD.ENTERED),
        ),
      ),
    )
    .limit(1);
  return Boolean(link);
}

/**
 * Whether the expense has an open "amount differs" item in To do, the place
 * where a locked amount can be fixed. Reads are scoped to `orgId`.
 */
export async function hasOpenAmountMismatch(
  orgId: string,
  expenseId: string,
  reader: Reader = db,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<boolean> {
  if (!isUuid(expenseId)) return false;
  const [flag] = await reader
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        documentKinds.length > 0
          ? or(
              eq(documentFlags.expenseId, expenseId),
              eq(documentFlags.documentId, expenseId),
            )
          : eq(documentFlags.expenseId, expenseId),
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
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<boolean> {
  return (
    amountsChanged(existing, next) &&
    (await isAmountLocked(orgId, { expenseId }, reader, documentKinds))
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
