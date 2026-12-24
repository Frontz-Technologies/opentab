import { and, eq, inArray, sql } from "drizzle-orm";
import {
  documents,
  paymentAllocations,
  payments,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { loadCredited, openBalance } from "./balance";
import { DocumentNotFoundError, PaymentRefusedError } from "./errors";
import { ACTIONS } from "./transitions";
import { DIRECTION, type Kind } from "./kinds";
import { Money } from "./money";
import { assertPeriodOpen } from "./period";

type Allocation = { documentId: string; amount: string };

/** Locks the documents of the organisation in id order, one statement. */
async function lockInOrder(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Document[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), inArray(documents.id, ids)))
    .orderBy(documents.id)
    .for("update");
}

const isPayable = (doc: Document): boolean =>
  !doc.deletedAt &&
  ACTIONS[doc.kind as Kind].some(
    (e) => e.action === "record_payment" && e.from.includes(doc.status),
  );

const isMoney = (value: string): boolean =>
  /^\d+(\.\d{1,2})?$/.test(value) && new Money(value).gt(0);

/**
 * Records a payment and applies it to documents. The payment row is inserted
 * first, then every allocated document is locked in id order (one statement),
 * which is the order voidPayment takes too. Allocations may add up to less
 * than the amount: the rest stays unallocated. Only the payment's own date is
 * checked against closed periods. A refusal throws; the caller's transaction
 * rolls back what was written before it.
 */
export async function recordPayment(
  db: Db,
  input: {
    orgId: string;
    direction: "in" | "out";
    paidOn: string;
    amount: string;
    currencyCode: string;
    exchangeRate?: string;
    meansCode?: string | null;
    reference?: string | null;
    contactId?: string | null;
    notes?: string | null;
    allocations: Allocation[];
  },
): Promise<{ paymentId: string }> {
  const { orgId, allocations } = input;
  if (!isMoney(input.amount) || !allocations.every((a) => isMoney(a.amount))) {
    throw new PaymentRefusedError("invalid_amount", "Amounts must be positive");
  }
  const ids = allocations.map((a) => a.documentId);
  if (new Set(ids).size !== ids.length) {
    throw new PaymentRefusedError(
      "duplicate_allocation",
      "A document can be allocated once per payment",
    );
  }
  const allocated = allocations.reduce(
    (sum, a) => sum.plus(a.amount),
    new Money(0),
  );
  if (allocated.gt(input.amount)) {
    throw new PaymentRefusedError(
      "allocation_exceeds_payment",
      "The allocations are more than the payment",
    );
  }
  await assertPeriodOpen(db, orgId, [input.paidOn]);

  const [payment] = await db
    .insert(payments)
    .values({
      orgId,
      direction: input.direction,
      paidOn: input.paidOn,
      amount: input.amount,
      currencyCode: input.currencyCode,
      exchangeRate: input.exchangeRate ?? "1",
      meansCode: input.meansCode ?? null,
      reference: input.reference ?? null,
      contactId: input.contactId ?? null,
      notes: input.notes ?? null,
    })
    .returning({ id: payments.id });

  const rows = await lockInOrder(db, orgId, ids);
  if (rows.length !== ids.length) throw new DocumentNotFoundError();
  const credited = await loadCredited(db, orgId, ids);
  for (const doc of rows) {
    const amount = allocations.find((a) => a.documentId === doc.id)!.amount;
    if (!isPayable(doc)) {
      throw new PaymentRefusedError(
        "not_payable",
        `A ${doc.kind} that is ${doc.status} takes no payment`,
      );
    }
    if (
      DIRECTION[doc.kind as Kind] === "sale"
        ? input.direction !== "in"
        : input.direction !== "out"
    ) {
      throw new PaymentRefusedError(
        "direction_mismatch",
        `A ${doc.kind} takes payments ${DIRECTION[doc.kind as Kind] === "sale" ? "in" : "out"}`,
      );
    }
    if (doc.currencyCode !== input.currencyCode) {
      throw new PaymentRefusedError(
        "currency_mismatch",
        "The payment is in another currency than the document",
      );
    }
    const open = openBalance({
      payableTotal: doc.payableTotal,
      paidTotal: doc.paidTotal,
      credits: [credited.get(doc.id) ?? null],
    });
    if (new Money(amount).gt(open)) {
      throw new PaymentRefusedError(
        "exceeds_open_balance",
        `The allocation is more than the open balance of ${open}`,
      );
    }
  }

  for (const doc of rows) {
    const amount = allocations.find((a) => a.documentId === doc.id)!.amount;
    await db
      .insert(paymentAllocations)
      .values({ orgId, paymentId: payment.id, documentId: doc.id, amount });
    await db
      .update(documents)
      .set({
        paidTotal: new Money(doc.paidTotal).plus(amount).toFixed(2),
        updatedAt: sql`now()`,
      })
      .where(and(eq(documents.orgId, orgId), eq(documents.id, doc.id)));
  }
  return { paymentId: payment.id };
}

/**
 * Voids a payment and takes its allocations back. Locks the payment row first,
 * then its documents in id order, the order recordPayment uses.
 */
export async function voidPayment(
  db: Db,
  input: { orgId: string; paymentId: string; now?: Date },
): Promise<void> {
  const { orgId, paymentId } = input;
  const [payment] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.orgId, orgId), eq(payments.id, paymentId)))
    .for("update");
  if (!payment) {
    throw new PaymentRefusedError("payment_not_found", "Payment not found");
  }
  if (payment.voidedAt) {
    throw new PaymentRefusedError(
      "payment_voided",
      "The payment is already void",
    );
  }
  await assertPeriodOpen(db, orgId, [payment.paidOn]);
  const allocations = await db
    .select()
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        eq(paymentAllocations.paymentId, paymentId),
      ),
    );
  const rows = await lockInOrder(
    db,
    orgId,
    allocations.map((a) => a.documentId),
  );
  for (const doc of rows) {
    const amount = allocations.find((a) => a.documentId === doc.id)!.amount;
    await db
      .update(documents)
      .set({
        paidTotal: new Money(doc.paidTotal).minus(amount).toFixed(2),
        updatedAt: sql`now()`,
      })
      .where(and(eq(documents.orgId, orgId), eq(documents.id, doc.id)));
  }
  await db
    .update(payments)
    .set({ voidedAt: input.now ?? new Date() })
    .where(and(eq(payments.orgId, orgId), eq(payments.id, paymentId)));
}
