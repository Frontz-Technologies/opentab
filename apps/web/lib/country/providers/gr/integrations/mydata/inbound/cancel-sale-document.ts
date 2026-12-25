// A sale issued elsewhere and cancelled at the source: its active payments are
// voided, then the document. One transaction, safe to repeat. Nothing is sent
// to the tax authority.

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  inboundDocuments,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  DocumentNotFoundError,
  PeriodClosedError,
  applyTransition,
  assertPeriodOpen,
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

/** True when one of the payments also pays another document. */
async function sharesAPayment(db: Db, orgId: string, ids: string[]) {
  if (ids.length === 0) return false;
  const rows = await db
    .select({ documentId: paymentAllocations.documentId })
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        inArray(paymentAllocations.paymentId, ids),
      ),
    );
  return rows.length > ids.length;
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
  if (doc.issuer !== "external" || !sale) return "person";
  if (doc.status === "void") return "already";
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
 * A cancellation that waits for a closed period: the row keeps it in its
 * payload, and `retryWaitingCancels` tries again on every run.
 */
export async function keepWaiting(
  db: Db,
  orgId: string,
  inboundDocumentId: string,
): Promise<void> {
  await db
    .update(inboundDocuments)
    .set({
      rawPayloadJson: sql`coalesce(${inboundDocuments.rawPayloadJson}, '{}'::jsonb) || jsonb_build_object('cancelledByMark', coalesce(${inboundDocuments.rawPayloadJson} ->> 'cancelledByMark', 'pending'))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
}
