import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  documentFlags,
  inboxItems,
  paymentAllocations,
  payments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { MovedPayment } from "@/lib/books";
import { savedPaymentDemand } from "./incomplete";

/** The live payments of a bill. */
const livePayments = (db: Db, orgId: string, billId: string) =>
  db
    .select({ id: payments.id, origin: payments.origin, proof: payments.proof })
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
      source: inboxItems.source,
      payload: inboxItems.rawPayloadJson,
    })
    .from(inboxItems)
    .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, rowId)));
  if (!row) return false;
  if (row.source === INBOX_ITEM_SOURCE.MAILBOX) {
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
      inboxItemId: rowId,
      detailJson: { quote: live[0].proof, paymentId: live[0].id },
    })
    .onConflictDoNothing();
}

/** After a merge, every copy now on the bill that stays may speak against its payment. */
export async function raiseDoubtsAfterMerge(
  db: Db,
  orgId: string,
  billId: string,
  moved: MovedPayment | null,
): Promise<void> {
  // The doubt asks about the same money under its new id; a dismissed one too.
  if (moved) {
    await db
      .update(documentFlags)
      .set({
        detailJson: sql`jsonb_set(${documentFlags.detailJson}, '{paymentId}', to_jsonb(${moved.to}::text))`,
      })
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.kind, DOCUMENT_FLAG_KIND.PAYMENT_DOUBTED),
          sql`${documentFlags.detailJson}->>'paymentId' = ${moved.from}`,
        ),
      );
  }
  const rows = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.documentId, billId)))
    .orderBy(inboxItems.id);
  await closeStaleDoubts(db, orgId);
  for (const { id } of rows) await raisePaymentDoubt(db, orgId, id, billId);
}

type Pair = { newerId: string; olderId: string };

/**
 * What the "Same document?" pairs' payments say, in one read. `quotes`, keyed
 * by the newer bill: the words that paid it, when the merge would move that
 * payment (the older bill never had one). `bothTyped`: the pairs where each
 * bill has a live payment a person typed, so a merge would void one.
 */
export async function mergePayments(
  db: Db,
  orgId: string,
  pairs: Pair[],
): Promise<{ quotes: Map<string, string>; bothTyped: Pair[] }> {
  const quotes = new Map<string, string>();
  if (pairs.length === 0) return { quotes, bothTyped: [] };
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
  const typed = new Set(
    paid
      .filter((p) => p.origin === "manual" && !p.voidedAt)
      .map((p) => p.billId),
  );
  const bothTyped = pairs.filter(
    (p) => typed.has(p.newerId) && typed.has(p.olderId),
  );
  return { quotes, bothTyped };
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

/**
 * Closes the doubts whose payment is undone. Call it after a void, in the same
 * transaction: the bills are still locked, so a link raising one has committed.
 */
export async function closeStaleDoubts(db: Db, orgId: string): Promise<void> {
  // Locked in id order, so two transactions cannot take the same ones crosswise.
  const stale = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        not(doubtStillStands(db, orgId)),
      ),
    )
    .orderBy(documentFlags.id)
    .for("update");
  if (stale.length === 0) return;
  await db
    .update(documentFlags)
    .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED, updatedAt: new Date() })
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        inArray(
          documentFlags.id,
          stale.map((f) => f.id),
        ),
      ),
    );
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
            sql`${payments.id}::text = ${documentFlags.detailJson}->>'paymentId'`,
            isNull(payments.voidedAt),
          ),
        ),
    ),
  ) as SQL;
