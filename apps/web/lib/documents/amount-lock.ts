import { and, eq, isNull, ne, or } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isUuid } from "./ids";

/** The database or a transaction handle: reads inside a transaction must use the latter. */
type Reader = Pick<typeof db, "select">;

/**
 * Whether the amounts of an expense or invoice come from a source and must
 * not be edited in the app. An expense is locked while a source row that was
 * not ignored links to it, unless the amount was typed by hand (link method
 * `entered`). An invoice is locked when it came from outside
 * (`origin = external`). Reads are scoped to `orgId`.
 */
export async function isAmountLocked(
  orgId: string,
  target: { expenseId: string } | { invoiceId: string },
  reader: Reader = db,
): Promise<boolean> {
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
        eq(documentFlags.expenseId, expenseId),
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
