import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { creditNotes, invoices } from "@opentab/db/schema";
import {
  creditedAmount,
  FULL_CREDIT_TOLERANCE,
  openBalance,
} from "@/lib/reports";

const toCents = (amount: string) => Math.round(Number(amount) * 100);
const fromCents = (cents: number) => (cents / 100).toFixed(2);
// Same tolerance as the SQL `fullyCredited`; the cap in credit-cap.ts allows
// none. Change both or neither.
const TOLERANCE_CENTS = Math.round(Number(FULL_CREDIT_TOLERANCE) * 100);

export interface InvoiceCredit {
  total: string;
  /** Published and sent credit notes in the invoice's currency. */
  credited: string;
  /** What the client still owes: never below zero. */
  open: string;
  /** Invoice total less the credit, never below zero. */
  net: string;
  /** Credit above the invoice total, "0.00" when there is none. */
  excess: string;
  hasCredit: boolean;
  /** Nothing is left to credit, so a new credit note is pointless. */
  fullyCredited: boolean;
  overCredited: boolean;
}

/** Figures for the invoice screen from the three amounts the database gives. */
export function summariseCredit(
  total: string,
  credited: string,
  open: string,
): InvoiceCredit {
  const totalCents = toCents(total);
  const creditedCents = toCents(credited);
  return {
    total: fromCents(totalCents),
    credited: fromCents(creditedCents),
    open: fromCents(Math.max(toCents(open), 0)),
    net: fromCents(Math.max(totalCents - creditedCents, 0)),
    excess: fromCents(Math.max(creditedCents - totalCents, 0)),
    hasCredit: creditedCents > 0,
    fullyCredited:
      totalCents > 0 &&
      creditedCents > 0 &&
      creditedCents >= totalCents - TOLERANCE_CENTS,
    overCredited: creditedCents > totalCents,
  };
}

/**
 * The credit notes against one invoice (any status, oldest first) and the
 * credit figures. Both queries are scoped by the organisation, so another
 * organisation's invoice id gives null. Reads only.
 */
export async function loadInvoiceCredit(
  db: Pick<Db, "select">,
  orgId: string,
  invoiceId: string,
) {
  const [amounts] = await db
    .select({
      total: invoices.total,
      credited: sql<string>`${creditedAmount("invoice")}::numeric(12,2)::text`,
      open: sql<string>`${openBalance("invoice")}::numeric(12,2)::text`,
    })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)));
  if (!amounts) return null;
  const notes = await db
    .select({
      id: creditNotes.id,
      creditNoteNumber: creditNotes.creditNoteNumber,
      issueDate: creditNotes.issueDate,
      status: creditNotes.status,
      total: creditNotes.total,
      currencyCode: creditNotes.currencyCode,
    })
    .from(creditNotes)
    .where(
      and(eq(creditNotes.invoiceId, invoiceId), eq(creditNotes.orgId, orgId)),
    )
    .orderBy(asc(creditNotes.issueDate), asc(creditNotes.createdAt));
  return {
    notes,
    credit: summariseCredit(amounts.total, amounts.credited, amounts.open),
  };
}
