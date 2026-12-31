import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  or,
  type SQL,
} from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  paymentAllocations,
  payments,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { savedPaymentDemand } from "./incomplete";

/** The live payments of a bill. */
const livePayments = (db: Db, orgId: string, billId: string) =>
  db
    .select({ origin: payments.origin, proof: payments.proof })
    .from(payments)
    .innerJoin(
      paymentAllocations,
      and(
        eq(paymentAllocations.orgId, payments.orgId),
        eq(paymentAllocations.paymentId, payments.id),
      ),
    )
    .where(
      and(
        eq(payments.orgId, orgId),
        eq(paymentAllocations.documentId, billId),
        isNull(payments.voidedAt),
      ),
    );

/**
 * Whether a copy says the money was not paid on the spot, or asks for it: a tax
 * record naming another way of paying, a file with a demand for payment.
 */
async function speaksAgainstPaid(
  db: Db,
  orgId: string,
  rowId: string,
): Promise<boolean> {
  const [row] = await db
    .select({
      source: inboundDocuments.source,
      payload: inboundDocuments.rawPayloadJson,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.orgId, orgId), eq(inboundDocuments.id, rowId)),
    );
  if (!row) return false;
  if (row.source === INBOUND_DOCUMENT_SOURCE.MAILBOX) {
    return savedPaymentDemand(row.payload);
  }
  // Loaded on demand: lib/country imports this module back.
  const { recordPaidOnSpot } = await import("@/lib/country");
  return recordPaidOnSpot(row.payload) === false;
}

/**
 * Asks a person about a bill whose only payment a file's words made, when the
 * copy just linked speaks against it. The payment stays. Asked once per bill;
 * in the caller's transaction, with the bill locked.
 */
export async function raisePaymentDoubt(
  db: Db,
  orgId: string,
  rowId: string,
  billId: string,
): Promise<void> {
  const live = await livePayments(db, orgId, billId);
  if (live.length !== 1 || live[0].origin !== "file") return;
  const [asked] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.documentId, billId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.PAYMENT_DOUBTED),
      ),
    )
    .limit(1);
  if (asked || !(await speaksAgainstPaid(db, orgId, rowId))) return;
  await db
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.PAYMENT_DOUBTED,
      documentId: billId,
      inboundDocumentId: rowId,
      detailJson: { quote: live[0].proof },
    })
    .onConflictDoNothing();
}

/** After a merge, every copy now on the bill that stays may speak against its payment. */
export async function raiseDoubtsAfterMerge(
  db: Db,
  orgId: string,
  billId: string,
): Promise<void> {
  const rows = await db
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.documentId, billId),
      ),
    )
    .orderBy(inboundDocuments.id);
  for (const { id } of rows) await raisePaymentDoubt(db, orgId, id, billId);
}

/**
 * For each "Same document?" pair, the words that paid the newer bill, when the
 * merge would move that payment: the older bill never had one. Keyed by the
 * newer bill.
 */
export async function movingQuotes(
  db: Db,
  orgId: string,
  pairs: { newerId: string; olderId: string }[],
): Promise<Map<string, string>> {
  const quotes = new Map<string, string>();
  if (pairs.length === 0) return quotes;
  const paid = await db
    .select({
      billId: paymentAllocations.documentId,
      proof: payments.proof,
      origin: payments.origin,
      voidedAt: payments.voidedAt,
    })
    .from(paymentAllocations)
    .innerJoin(
      payments,
      and(
        eq(payments.orgId, paymentAllocations.orgId),
        eq(payments.id, paymentAllocations.paymentId),
      ),
    )
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        inArray(
          paymentAllocations.documentId,
          pairs.flatMap((p) => [p.newerId, p.olderId]),
        ),
      ),
    );
  for (const { newerId, olderId } of pairs) {
    if (paid.some((p) => p.billId === olderId)) continue;
    const moving = paid.find(
      (p) => p.billId === newerId && p.origin === "file" && !p.voidedAt,
    );
    if (moving?.proof) quotes.set(newerId, moving.proof);
  }
  return quotes;
}

/** For each bill, the payment a file's words made: what "Undo" on a card takes back. */
export async function filePayments(
  db: Db,
  orgId: string,
  billIds: string[],
): Promise<Map<string, string>> {
  if (billIds.length === 0) return new Map();
  const rows = await db
    .select({
      billId: paymentAllocations.documentId,
      paymentId: payments.id,
    })
    .from(payments)
    .innerJoin(
      paymentAllocations,
      and(
        eq(paymentAllocations.orgId, payments.orgId),
        eq(paymentAllocations.paymentId, payments.id),
      ),
    )
    .where(
      and(
        eq(payments.orgId, orgId),
        inArray(paymentAllocations.documentId, billIds),
        eq(payments.origin, "file"),
        isNull(payments.voidedAt),
      ),
    );
  return new Map(rows.map((r) => [r.billId, r.paymentId]));
}

/** The payments that stand on each of these expenses, oldest first. */
export async function standingPayments(
  db: Db,
  orgId: string,
  billIds: string[],
) {
  if (billIds.length === 0) return [];
  return db
    .select({
      billId: paymentAllocations.documentId,
      date: payments.paidOn,
      amount: paymentAllocations.amount,
      origin: payments.origin,
      proof: payments.proof,
    })
    .from(payments)
    .innerJoin(
      paymentAllocations,
      and(
        eq(paymentAllocations.orgId, payments.orgId),
        eq(paymentAllocations.paymentId, payments.id),
      ),
    )
    .where(
      and(
        eq(payments.orgId, orgId),
        inArray(paymentAllocations.documentId, billIds),
        isNull(payments.voidedAt),
      ),
    )
    .orderBy(payments.paidOn, payments.createdAt);
}

/** A doubt is about a payment: once that is undone, its card has nothing to ask. */
export const doubtStillStands = (db: Db, orgId: string): SQL =>
  or(
    ne(documentFlags.kind, DOCUMENT_FLAG_KIND.PAYMENT_DOUBTED),
    exists(
      db
        .select({ origin: payments.origin })
        .from(payments)
        .innerJoin(
          paymentAllocations,
          and(
            eq(paymentAllocations.orgId, payments.orgId),
            eq(paymentAllocations.paymentId, payments.id),
          ),
        )
        .where(
          and(
            eq(payments.orgId, orgId),
            eq(paymentAllocations.documentId, documentFlags.documentId),
            eq(payments.origin, "file"),
            isNull(payments.voidedAt),
          ),
        ),
    ),
  ) as SQL;
