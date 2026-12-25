import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import {
  documents,
  organisations,
  paymentAllocations,
  payments,
  type Document,
  type Payment,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { openBalance } from "./balance";
import { creditedAmount } from "./credits";
import { DocumentNotFoundError, InvalidContentError } from "./errors";
import { hasSupplier } from "./input";
import { Money } from "./money";
import { recordPayment, voidPayment } from "./payments";
import { lockDocument } from "./state";
import type { Totals } from "./totals";
import { updateDocument, type HeaderChanges } from "./update";
import type { ContentInput } from "./content";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day, as text: "" and 2026-02-30 are refused. */
export function assertPaidOn(paidOn: string): void {
  const day = new Date(`${paidOn}T00:00:00Z`);
  const real =
    ISO_DATE.test(paidOn) &&
    !Number.isNaN(day.getTime()) &&
    day.toISOString().slice(0, 10) === paidOn;
  if (!real) {
    throw new InvalidContentError("invalid_date", "paidOn is not a date");
  }
}

/** Only a bill is handled here; another kind (or organisation) looks like no document. */
function assertBill(doc: Document): void {
  if (doc.kind !== "bill") throw new DocumentNotFoundError();
}

type Held = { payment: Payment; amount: string };

const activePayments = (db: Db, orgId: string, documentId: string) =>
  db
    .select({ payment: payments, amount: paymentAllocations.amount })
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
        eq(paymentAllocations.documentId, documentId),
        isNull(payments.voidedAt),
      ),
    )
    .orderBy(asc(payments.id)) as Promise<Held[]>;

/**
 * Lock order of every bill writer, the order voidPayment takes: the payments
 * of the bill first (by id), then the bill. A payment that was voided while we
 * waited for it is no longer held; one that appeared meanwhile cannot be locked
 * now without breaking the order, so the caller reads again (changed_elsewhere).
 */
export async function lockBillWithPayments(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<{ doc: Document; held: Held[] }> {
  const ids = (await activePayments(db, orgId, documentId)).map(
    (h) => h.payment.id,
  );
  if (ids.length > 0) {
    await db
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.orgId, orgId), inArray(payments.id, ids)))
      .orderBy(asc(payments.id))
      .for("update");
  }
  const doc = await lockDocument(db, orgId, documentId);
  assertBill(doc);
  const held = await activePayments(db, orgId, documentId);
  if (held.some((h) => !ids.includes(h.payment.id))) {
    throw new InvalidContentError(
      "changed_elsewhere",
      "The bill was paid while it was being saved",
    );
  }
  return { doc, held };
}

/**
 * The one payment that pays the bill whole, or null when it has none. Several
 * payments, a partial one and a payment shared with other documents are not
 * ours to move: `several_payments`, use the payment capabilities.
 */
export async function wholePayment(
  db: Db,
  doc: Document,
  held: Held[],
): Promise<Payment | null> {
  if (held.length === 0) return null;
  const [{ payment, amount }] = held;
  const [{ n }] = await db
    .select({ n: count() })
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.orgId, doc.orgId),
        eq(paymentAllocations.paymentId, payment.id),
      ),
    );
  const open = openBalance({
    payableTotal: doc.payableTotal,
    paidTotal: doc.paidTotal,
    credits: [await creditedAmount(db, doc.orgId, doc.id)],
  });
  if (
    held.length > 1 ||
    n !== 1 ||
    !new Money(amount).eq(payment.amount) ||
    !new Money(amount).eq(doc.paidTotal) ||
    new Money(open).gt(0)
  ) {
    throw new InvalidContentError(
      "several_payments",
      "The bill has more than one payment or a partial one",
    );
  }
  return payment;
}

/**
 * Records one payment over the whole open balance of a bill on `paidOn`, in the
 * bill's currency (its rate only in a foreign one). The payment checks its own
 * date against closed periods, never the bill's. Nothing open: null.
 */
export async function payInFull(
  db: Db,
  input: { orgId: string; documentId: string; paidOn: string },
): Promise<{ paymentId: string } | null> {
  const { orgId, documentId, paidOn } = input;
  assertPaidOn(paidOn);
  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
  if (!doc) throw new DocumentNotFoundError();
  assertBill(doc);
  const open = openBalance({
    payableTotal: doc.payableTotal,
    paidTotal: doc.paidTotal,
    credits: [await creditedAmount(db, orgId, documentId)],
  });
  if (!new Money(open).gt(0)) return null;
  const [org] = await db
    .select({ base: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return recordPayment(db, {
    orgId,
    direction: "out",
    paidOn,
    amount: open,
    currencyCode: doc.currencyCode,
    exchangeRate: org?.base === doc.currencyCode ? null : doc.exchangeRate,
    contactId: doc.contactId,
    allocations: [{ documentId, amount: open }],
  });
}

/** Somebody must be owed: a bill with an open amount names its supplier. Checked on the result, under the lock. */
export async function assertOwedToSomeone(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<void> {
  const doc = await lockDocument(db, orgId, documentId);
  const open = openBalance({
    payableTotal: doc.payableTotal,
    paidTotal: doc.paidTotal,
    credits: [await creditedAmount(db, orgId, documentId)],
  });
  if (new Money(open).gt(0) && !hasSupplier(doc)) {
    throw new InvalidContentError(
      "supplier_required",
      "A bill with an open amount needs a supplier: a contact or a name",
    );
  }
}

const isLocked = (e: unknown): boolean =>
  e instanceof InvalidContentError &&
  (e.code === "total_below_committed" || e.code === "currency_locked");

/**
 * Edits a bill and, when `paidOn` is given, its payment: "paid in full on that
 * date". Absent: payments are untouched. A date: with the same date and the same
 * payable nothing moves; otherwise the one whole payment is voided and a new one
 * is recorded over the open balance. null: the payment is voided. Every rule
 * holds on the RESULT, in one transaction.
 */
export async function updateBill(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    changes?: HeaderChanges;
    content?: ContentInput;
    seenRate?: { currencyCode: string; issueDate: string };
    version?: string;
    paidOn?: string | null;
  },
): Promise<Totals | undefined> {
  const { orgId, documentId, paidOn, ...rest } = input;
  if (paidOn !== undefined && paidOn !== null) assertPaidOn(paidOn);
  return db.transaction(async (tx) => {
    const { doc, held } = await lockBillWithPayments(tx, orgId, documentId);
    const run = () =>
      updateDocument(tx, {
        orgId,
        documentId,
        ...rest,
        supplierOptional: true,
      });
    let totals: Totals | undefined;
    if (paidOn === undefined) {
      totals = await run();
    } else {
      const whole = await wholePayment(tx, doc, held);
      let updated = false;
      if (whole && whole.paidOn === paidOn) {
        // Same day: when the payable still equals the payment, it stays.
        try {
          totals = await tx.transaction(run);
          updated = true;
        } catch (e) {
          if (!isLocked(e)) throw e;
        }
        if (updated) {
          const now = await lockDocument(tx, orgId, documentId);
          if (new Money(now.payableTotal).eq(whole.amount)) return totals;
        }
      }
      if (whole) await voidPayment(tx, { orgId, paymentId: whole.id });
      if (!updated) totals = await run();
      if (paidOn !== null) await payInFull(tx, { orgId, documentId, paidOn });
    }
    await assertOwedToSomeone(tx, orgId, documentId);
    return totals;
  });
}
