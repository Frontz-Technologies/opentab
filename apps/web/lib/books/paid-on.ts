import { and, asc, eq, inArray, isNull } from "drizzle-orm";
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
import { updateDocumentWith, type HeaderChanges } from "./update";
import { assertVersion } from "./version";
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
 * The first half of the lock order of every bill writer, the order voidPayment
 * takes: the active payments of the bill, by id. Returns their ids.
 */
export async function lockBillPayments(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<string[]> {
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
  return ids;
}

/**
 * Lock order of every bill writer: the payments of the bill first (by id),
 * then the bill. A payment that was voided while we waited for it is no longer
 * held; one that appeared meanwhile cannot be locked now without breaking the
 * order, so the caller reads again (changed_elsewhere).
 */
export async function lockBillWithPayments(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<{ doc: Document; held: Held[] }> {
  const ids = await lockBillPayments(db, orgId, documentId);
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

/** What the bill needs in payments: payable less credits. */
async function neededFor(db: Db, doc: Document) {
  return new Money(doc.payableTotal).minus(
    await creditedAmount(db, doc.orgId, doc.id),
  );
}

/** Several payments, a partial one or one shared with other documents: not ours to move. */
async function isPaidInParts(
  db: Db,
  doc: Document,
  held: Held[],
): Promise<boolean> {
  if (held.length === 0) return false;
  const [{ payment, amount }] = held;
  return (
    held.length > 1 ||
    !new Money(amount).eq(payment.amount) ||
    (await neededFor(db, doc)).gt(doc.paidTotal)
  );
}

/**
 * The one payment that pays the bill whole, or null when it has none. A bill
 * paid in parts is `several_payments`: use the payment capabilities.
 */
export async function wholePayment(
  db: Db,
  doc: Document,
  held: Held[],
): Promise<Payment | null> {
  if (await isPaidInParts(db, doc, held)) {
    throw new InvalidContentError(
      "several_payments",
      "The bill has more than one payment or a partial one",
    );
  }
  return held[0]?.payment ?? null;
}

/** The rate a payment of the bill states: none in the organisation's own currency. */
async function paymentRate(db: Db, doc: Document): Promise<string | null> {
  const [org] = await db
    .select({ base: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, doc.orgId));
  return org?.base === doc.currencyCode ? null : doc.exchangeRate;
}

/**
 * Records one payment over the whole open balance of a bill on `paidOn`, in the
 * bill's currency (its rate only in a foreign one). The payment checks its own
 * date against closed periods, never the bill's. Nothing open: null.
 */
export async function payInFull(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    paidOn: string;
    /** What a payment that is paid again keeps: means, reference and note; a payer and a rate only when given (set by hand, the edit left them alone). */
    carry?: Pick<Payment, "meansCode" | "reference" | "notes"> & {
      contactId?: string | null;
      exchangeRate?: string | null;
    };
  },
): Promise<{ paymentId: string } | null> {
  const { orgId, documentId, paidOn, carry } = input;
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
  return recordPayment(db, {
    orgId,
    direction: "out",
    paidOn,
    amount: open,
    currencyCode: doc.currencyCode,
    exchangeRate: carry?.exchangeRate ?? (await paymentRate(db, doc)),
    contactId: carry?.contactId !== undefined ? carry.contactId : doc.contactId,
    meansCode: carry?.meansCode,
    reference: carry?.reference,
    notes: carry?.notes,
    allocations: [{ documentId, amount: open }],
  });
}

/** Somebody must be owed: a bill with an open amount names its supplier. Checked on the result, under the lock. */
async function assertOwedToSomeone(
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
 * What a payment that is made again keeps: its words always; its payer and
 * rate (set by hand) only when this edit moved neither the contact nor the
 * currency and rate of the bill.
 */
async function carryOf(
  db: Db,
  whole: Payment,
  before: Document,
  now: Document,
): Promise<NonNullable<Parameters<typeof payInFull>[1]["carry"]>> {
  const sameRate =
    before.currencyCode === now.currencyCode &&
    new Money(before.exchangeRate).eq(now.exchangeRate);
  return {
    meansCode: whole.meansCode,
    reference: whole.reference,
    notes: whole.notes,
    ...(before.contactId === now.contactId && { contactId: whole.contactId }),
    ...(sameRate &&
      (await paymentRate(db, now)) !== null && {
        exchangeRate: whole.exchangeRate,
      }),
  };
}

/**
 * True when the bill was credited after it was paid, so its payment is larger
 * than it needs: that is what really was paid, and another day is refused.
 */
async function isOverpaid(
  db: Db,
  doc: Document,
  whole: Payment | null,
  paidOn: string | null,
): Promise<boolean> {
  if (!whole || !(await neededFor(db, doc)).lt(whole.amount)) return false;
  if (paidOn !== null && paidOn !== whole.paidOn) {
    throw new InvalidContentError(
      "several_payments",
      "The payment is larger than the bill needs after its credits",
    );
  }
  return true;
}

/**
 * On its own day a payment stays when it still pays what the bill needs, to
 * the same payer at the same rate. What THIS edit changed decides: a payment
 * set up differently by hand stays when the edit left its payer and rate alone.
 */
async function paymentStays(
  db: Db,
  whole: Payment,
  before: Document,
  now: Document,
  overpaid: boolean,
): Promise<boolean> {
  const needed = await neededFor(db, now);
  if (overpaid) return !needed.gt(whole.amount);
  const rate = (await paymentRate(db, now)) ?? "1";
  const payerStays =
    whole.contactId === now.contactId || before.contactId === now.contactId;
  const rateStays =
    new Money(whole.exchangeRate).eq(rate) ||
    (before.currencyCode === now.currencyCode &&
      new Money(before.exchangeRate).eq(now.exchangeRate));
  return needed.eq(whole.amount) && payerStays && rateStays;
}

/**
 * Edits a bill and, when `paidOn` is given, its payment: "paid in full on that
 * date". Absent: payments are untouched. A date: when the payment already is
 * that day's, covers what the edited bill still needs (payable less credits)
 * and has the bill's contact and rate (or this edit changed neither), nothing
 * moves; otherwise the one whole payment is voided and a new one is recorded
 * over the open balance. A payment larger than the bill needs (credited after
 * it was paid) is what really was paid: it stays on its day, and another day is
 * refused. null: the payment is voided; a bill paid in parts shows null too, so
 * its payments stay. The version is checked once, before the payment moves the
 * bill's own. Every rule holds on the RESULT, in one transaction.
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
    check?: Parameters<typeof updateDocumentWith>[1]["check"];
  },
): Promise<Totals | undefined> {
  const { orgId, documentId, paidOn, version, ...rest } = input;
  if (paidOn !== undefined && paidOn !== null) assertPaidOn(paidOn);
  // Only the payment changes: the bill itself, maybe in a closed period, is not written.
  const edits =
    rest.content !== undefined ||
    Object.values(rest.changes ?? {}).some((v) => v !== undefined);
  return db.transaction(async (tx) => {
    const { doc, held } = await lockBillWithPayments(tx, orgId, documentId);
    assertVersion(doc, version);
    const run = () =>
      edits
        ? updateDocumentWith(
            tx,
            { orgId, documentId, ...rest },
            { supplierOptional: true },
          )
        : Promise.resolve(undefined);
    let totals: Totals | undefined;
    if (
      paidOn === undefined ||
      (paidOn === null && (await isPaidInParts(tx, doc, held)))
    ) {
      totals = await run();
    } else {
      const whole = await wholePayment(tx, doc, held);
      const overpaid = await isOverpaid(tx, doc, whole, paidOn);
      let updated = false;
      if (whole && whole.paidOn === paidOn) {
        try {
          totals = await tx.transaction(run);
          updated = true;
        } catch (e) {
          if (overpaid || !isLocked(e)) throw e;
        }
        if (updated) {
          const now = await lockDocument(tx, orgId, documentId);
          if (await paymentStays(tx, whole, doc, now, overpaid)) return totals;
        }
      }
      if (whole) await voidPayment(tx, { orgId, paymentId: whole.id });
      if (!updated) totals = await run();
      if (paidOn !== null) {
        const now = await lockDocument(tx, orgId, documentId);
        await payInFull(tx, {
          orgId,
          documentId,
          paidOn,
          carry: whole ? await carryOf(tx, whole, doc, now) : undefined,
        });
      }
    }
    await assertOwedToSomeone(tx, orgId, documentId);
    return totals;
  });
}
