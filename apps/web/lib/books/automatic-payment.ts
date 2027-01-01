import { and, eq } from "drizzle-orm";
import {
  documents,
  paymentAllocations,
  payments,
  type Document,
  type Payment,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { isPayableKind, openBalance } from "./balance";
import { creditedAmount } from "./credits";
import { DIRECTION, isRecordStatus, type Kind } from "./kinds";
import { Money } from "./money";
import { paymentRate, recordPaymentWith } from "./payments";
import { assertPeriodOpen } from "./period";
import { lockDocument } from "./state";
import { nextUpdatedAt } from "./version";

/**
 * Why a payment is made without a person: the tax authority's record says cash
 * or card, or a file shows it was paid (its words).
 */
export type AutoProof =
  { origin: "record" } | { origin: "file"; proof: string };

/**
 * The one writer of an automatic payment: the whole open balance on the
 * document's date at the document's rate. Nothing is written for a credit, a
 * document that ever had a payment (also a void one, typed or automatic), or
 * nothing open, and nothing for a date after the company's today: money is never
 * recorded as moved in the future. Runs in the caller's transaction.
 */
export async function recordAutomaticPayment(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    paid: AutoProof;
    /** The company's day (`companyToday` of lib/company). */
    today: string;
  },
): Promise<{ paymentId: string } | null> {
  const { orgId, documentId, paid, today } = input;
  const doc = await lockDocument(db, orgId, documentId);
  if (!isPayableKind(doc.kind) || !isRecordStatus(doc.status)) return null;
  if (doc.issueDate > today) return null;
  // A void one counts: what a person undid is never paid again by itself.
  const [before] = await db
    .select({ id: paymentAllocations.id })
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        eq(paymentAllocations.documentId, documentId),
      ),
    )
    .limit(1);
  if (before) return null;
  const open = openBalance({
    payableTotal: doc.payableTotal,
    paidTotal: doc.paidTotal,
    credits: [await creditedAmount(db, orgId, documentId)],
  });
  if (!new Money(open).gt(0)) return null;
  return recordPaymentWith(
    db,
    {
      orgId,
      direction: DIRECTION[doc.kind as Kind] === "sale" ? "in" : "out",
      paidOn: doc.issueDate,
      amount: open,
      currencyCode: doc.currencyCode,
      exchangeRate: await paymentRate(db, doc),
      contactId: doc.contactId,
      allocations: [{ documentId, amount: open }],
    },
    {
      origin: paid.origin,
      documentId,
      proof: paid.origin === "file" ? paid.proof : null,
    },
  );
}

/** What an edit of the bill did to its automatic payment; `to` is 0.00 when it was voided. */
export type PaymentChange = { from: string; to: string };

/**
 * Runs an edit that may move the total or the rate of a document paid by
 * itself, and moves that payment with it: the new amount is the old one plus
 * what the edit added to the total, at the document's rate; at zero or below
 * the payment is voided. The row changes in place, never void and new: a
 * document takes one automatic payment in its life. The payment is taken off
 * the document before the edit, so the edit's own checks (credits, the total)
 * see what stays. The caller holds the locks, the payment's before the
 * document's, and its transaction rolls back a refusal.
 */
export async function followTotal<T>(
  db: Db,
  input: {
    doc: Document;
    payment: Payment;
    edit: () => Promise<T>;
    changed?: (change: PaymentChange) => void;
  },
): Promise<T> {
  const { doc, payment, edit, changed } = input;
  const { orgId, id: documentId } = doc;
  // The edit changes what was paid on that day, so its month must be open.
  await assertPeriodOpen(db, orgId, [payment.paidOn]);
  const allocated = and(
    eq(paymentAllocations.orgId, orgId),
    eq(paymentAllocations.paymentId, payment.id),
  );
  const [taken] = await db
    .delete(paymentAllocations)
    .where(allocated)
    .returning();
  await setPaidTotal(
    db,
    doc,
    new Money(doc.paidTotal).minus(taken.amount).toFixed(2),
  );

  const result = await edit();

  const now = await lockDocument(db, orgId, documentId);
  const amount = new Money(payment.amount)
    .plus(now.payableTotal)
    .minus(doc.payableTotal);
  const left = amount.gt(0);
  const to = left ? amount.toFixed(2) : "0.00";
  await db
    .update(payments)
    .set(
      left
        ? { amount: to, exchangeRate: (await paymentRate(db, now)) ?? "1" }
        : { voidedAt: new Date() },
    )
    .where(and(eq(payments.orgId, orgId), eq(payments.id, payment.id)));
  // A voided payment keeps its allocation, as after voidPayment: the history.
  await db.insert(paymentAllocations).values({
    orgId,
    paymentId: payment.id,
    documentId,
    amount: left ? to : taken.amount,
  });
  if (left) {
    await setPaidTotal(db, now, new Money(now.paidTotal).plus(to).toFixed(2));
  }
  if (!new Money(to).eq(payment.amount))
    changed?.({ from: payment.amount, to });
  return result;
}

async function setPaidTotal(
  db: Db,
  doc: Document,
  paidTotal: string,
): Promise<void> {
  await db
    .update(documents)
    .set({ paidTotal, updatedAt: nextUpdatedAt(doc.updatedAt) })
    .where(and(eq(documents.orgId, doc.orgId), eq(documents.id, doc.id)));
}
