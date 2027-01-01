// A sale issued elsewhere and cancelled at the source: its active payments are
// voided, then the document. One transaction, safe to repeat. Nothing is sent
// to the tax authority.

import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  documentFlags,
  documents,
  inboxItems,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  DocumentNotFoundError,
  PeriodClosedError,
  applyTransition,
  assertPeriodOpen,
  Money,
  lockDocument,
  voidPayment,
} from "@/lib/books";

/**
 * `person`: a card decides (our own document, a payment shared with other
 * documents, a kind this does not handle). `waiting`: a closed period; nothing
 * was changed and a later run tries again.
 */
export type CancelOutcome =
  "voided" | "already" | "person" | "waiting" | "gone";

/** The cancellation the tax office stated for a record, as its row keeps it. */
export const CANCEL_IN_PAYLOAD = sql<
  string | null
>`${inboxItems.rawPayloadJson} ->> 'cancelledByMark'`;

/** Keeps the cancellation on the record's row, before anything acts on it. */
export async function storeCancellation(
  db: Db,
  orgId: string,
  inboxItemId: string,
  mark: string,
): Promise<void> {
  await db
    .update(inboxItems)
    .set({
      rawPayloadJson: sql`coalesce(${inboxItems.rawPayloadJson}, '{}'::jsonb) || jsonb_build_object('cancelledByMark', ${mark}::text)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboxItems.id, inboxItemId),
        eq(inboxItems.orgId, orgId),
        sql`${CANCEL_IN_PAYLOAD} is distinct from ${mark}`,
      ),
    );
}

/**
 * A cancellation from the source that the document still waits for: a card for
 * it is open or waits for a closed period, or its source row carries it and no
 * card was raised yet. "Mark all as paid" leaves these out. Correlated with
 * `documents`.
 */
export const cancelPending = (db: Pick<Db, "select">): SQL => {
  const card = (of: SQL | undefined) =>
    db
      .select({ one: sql`1` })
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.orgId, documents.orgId),
          eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
          of,
        ),
      );
  return sql`(${or(
    exists(
      db
        .select({ one: sql`1` })
        .from(inboxItems)
        .where(
          and(
            eq(inboxItems.orgId, documents.orgId),
            eq(inboxItems.documentId, documents.id),
            isNotNull(CANCEL_IN_PAYLOAD),
            notExists(card(eq(documentFlags.inboxItemId, inboxItems.id))),
          ),
        ),
    ),
    exists(
      card(
        and(
          eq(documentFlags.documentId, documents.id),
          or(
            eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
            sql`${documentFlags.detailJson} ->> 'waiting' is not null`,
          ),
        ),
      ),
    ),
  )})`;
};

/** Active payments that pay the document, ordered by id. */
async function activePayments(db: Db, orgId: string, documentId: string) {
  return db
    .select({ id: payments.id, paidOn: payments.paidOn })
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
        isNull(payments.voidedAt),
        eq(paymentAllocations.documentId, documentId),
      ),
    )
    .orderBy(asc(payments.id));
}

/** True when one of the payments also pays another document, or has a rest that no document takes. */
async function sharesAPayment(db: Db, orgId: string, ids: string[]) {
  if (ids.length === 0) return false;
  const rows = await db
    .select({
      paymentId: paymentAllocations.paymentId,
      amount: paymentAllocations.amount,
    })
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        inArray(paymentAllocations.paymentId, ids),
      ),
    );
  if (rows.length > ids.length) return true;
  const paid = await db
    .select({ id: payments.id, amount: payments.amount })
    .from(payments)
    .where(and(eq(payments.orgId, orgId), inArray(payments.id, ids)));
  return paid.some((p) => {
    const allocated = rows.find((r) => r.paymentId === p.id);
    return !allocated || !new Money(allocated.amount).eq(p.amount);
  });
}

/**
 * Runs in the caller's transaction. The payment rows lock before the document,
 * the order a person's void of a payment takes, so the two cannot deadlock.
 */
export async function cancelSaleDocument(
  tx: Db,
  orgId: string,
  documentId: string,
): Promise<CancelOutcome> {
  const first = await activePayments(tx, orgId, documentId);
  if (first.length > 0) {
    await tx
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.orgId, orgId),
          inArray(
            payments.id,
            first.map((p) => p.id),
          ),
        ),
      )
      .orderBy(asc(payments.id))
      .for("update");
  }
  let doc;
  try {
    doc = await lockDocument(tx, orgId, documentId);
  } catch (e) {
    if (e instanceof DocumentNotFoundError) return "gone";
    throw e;
  }
  if (doc.deletedAt) return "gone";
  const sale = doc.kind === "invoice" || doc.kind === "credit_note";
  if (sale && doc.status === "void") return "already";
  if (doc.issuer !== "external" || !sale) return "person";
  // Read again under the document's lock: a payment recorded meanwhile counts.
  const active = await activePayments(tx, orgId, documentId);
  if (
    await sharesAPayment(
      tx,
      orgId,
      active.map((p) => p.id),
    )
  ) {
    return "person";
  }
  try {
    await assertPeriodOpen(tx, orgId, [
      doc.issueDate,
      ...active.map((p) => p.paidOn),
    ]);
  } catch (e) {
    if (e instanceof PeriodClosedError) return "waiting";
    throw e;
  }
  for (const p of active) {
    await voidPayment(tx, { orgId, paymentId: p.id });
  }
  await applyTransition(tx, {
    orgId,
    documentId,
    action: "void",
    voidReason: "cancelled_in_source",
  });
  return "voided";
}

/**
 * A cancellation that waits for a closed period: a card tells a person,
 * `retryWaitingCancels` tries again on every run and `closeWaiting` closes the
 * card when it went through.
 */
export async function keepWaiting(
  db: Db,
  orgId: string,
  inboxItemId: string,
  documentId: string,
): Promise<void> {
  // To the back of the retry queue, which takes the oldest first.
  await db
    .update(inboxItems)
    .set({ updatedAt: new Date() })
    .where(and(eq(inboxItems.id, inboxItemId), eq(inboxItems.orgId, orgId)));
  const [card] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItemId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
      ),
    )
    .limit(1);
  if (card) return;
  await db
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE,
      inboxItemId,
      documentId,
      detailJson: { waiting: "period_closed" },
    })
    .onConflictDoNothing();
}

/** Closes the card of a waiting cancellation; a card a person has to decide is left open. */
export async function closeWaiting(
  db: Db,
  orgId: string,
  inboxItemId: string,
): Promise<void> {
  await db
    .update(documentFlags)
    .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED, updatedAt: new Date() })
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItemId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        sql`${documentFlags.detailJson} ->> 'waiting' = 'period_closed'`,
      ),
    );
}
