import { and, eq, inArray } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  documents,
  organisations,
  paymentAllocations,
  payments,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { openBalance } from "./balance";
import { creditedAmount } from "./credits";
import { PaymentRefusedError, translateDbError } from "./errors";
import { ACTIONS } from "./transitions";
import { DIRECTION, type Kind } from "./kinds";
import { Money, minorUnits } from "./money";
import { assertPeriodOpen } from "./period";
import { lockDocuments } from "./state";
import { nextUpdatedAt } from "./version";

type Allocation = { documentId: string; amount: string };

const isPayable = (doc: Document): boolean =>
  !doc.deletedAt &&
  ACTIONS[doc.kind as Kind].some(
    (e) => e.action === "record_payment" && e.from.includes(doc.status),
  );

const DECIMAL = /^\d+(\.\d+)?$/;

/** A positive amount with no more decimals than the currency has (0.50 JPY is refused). */
const isMoney = (value: string, currency: string): boolean =>
  DECIMAL.test(value) &&
  new Money(value).gt(0) &&
  new Money(value).decimalPlaces() <= minorUnits(currency);

type PaymentInput = {
  orgId: string;
  direction: "in" | "out";
  currencyCode: string;
  exchangeRate?: string | null;
  amount: string;
  allocations: Allocation[];
};

/** Amounts are positive with the currency's decimals, one allocation per document, and they fit the payment. */
function assertAmounts(input: PaymentInput): void {
  const { allocations } = input;
  const currency = input.currencyCode;
  if (
    !isMoney(input.amount, currency) ||
    !allocations.every((a) => isMoney(a.amount, currency))
  ) {
    throw new PaymentRefusedError(
      "invalid_amount",
      `Amounts must be positive with at most ${minorUnits(currency)} decimals`,
    );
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
}

/** 1 is the rate of the base currency only; a foreign payment states a positive rate of its own. */
async function assertRate(
  db: Db,
  orgId: string,
  input: PaymentInput,
): Promise<void> {
  const stated = input.exchangeRate ?? null;
  const [org] = await db
    .select({ base: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (org?.base === input.currencyCode) {
    if (stated !== null && !(DECIMAL.test(stated) && new Money(stated).eq(1))) {
      throw new PaymentRefusedError(
        "exchange_rate_invalid",
        "A payment in the base currency has the exchange rate 1",
      );
    }
    return;
  }
  if (stated === null || !DECIMAL.test(stated) || new Money(stated).lte(0)) {
    throw new PaymentRefusedError(
      "exchange_rate_required",
      "A payment in a foreign currency needs an exchange rate",
    );
  }
}

/** The document takes this payment: payable, right direction and currency, within its open balance. */
async function assertAllocatable(
  db: Db,
  doc: Document,
  amount: string,
  input: PaymentInput,
): Promise<void> {
  const kind = doc.kind as Kind;
  if (!isPayable(doc)) {
    throw new PaymentRefusedError(
      "not_payable",
      `A ${doc.kind} that is ${doc.status} takes no payment`,
    );
  }
  const wanted = DIRECTION[kind] === "sale" ? "in" : "out";
  if (input.direction !== wanted) {
    throw new PaymentRefusedError(
      "direction_mismatch",
      `A ${doc.kind} takes payments ${wanted}`,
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
    credits: [await creditedAmount(db, input.orgId, doc.id)],
  });
  if (new Money(amount).gt(open)) {
    throw new PaymentRefusedError(
      "exceeds_open_balance",
      `The allocation is more than the open balance of ${open}`,
      open,
    );
  }
}

/** What marks a payment that no person made (automatic-payment.ts). */
export type AutoPayment = {
  origin: "record" | "file";
  documentId: string;
  proof: string | null;
};

/** The rate a payment of the document states: none in the organisation's own currency. */
export async function paymentRate(
  db: Db,
  doc: Document,
): Promise<string | null> {
  const [org] = await db
    .select({ base: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, doc.orgId));
  return org?.base === doc.currencyCode ? null : doc.exchangeRate;
}

/**
 * Records a payment and applies it to documents. The payment row is inserted
 * first, then every allocated document is locked in id order (one statement),
 * which is the order voidPayment takes too. Allocations may add up to less
 * than the amount: the rest stays unallocated. Only the payment's own date is
 * checked against closed periods. The payment's contact is who paid: it may be
 * empty and need not be the document's contact. A refusal throws; the caller's transaction
 * rolls back what was written before it.
 */
async function recordPaymentRows(
  db: Db,
  input: {
    orgId: string;
    direction: "in" | "out";
    paidOn: string;
    amount: string;
    currencyCode: string;
    exchangeRate?: string | null;
    meansCode?: string | null;
    reference?: string | null;
    contactId?: string | null;
    notes?: string | null;
    allocations: Allocation[];
  },
  auto?: AutoPayment,
): Promise<{ paymentId: string }> {
  const { orgId, allocations } = input;
  assertAmounts(input);
  await assertPeriodOpen(db, orgId, [input.paidOn]);
  await assertRate(db, orgId, input);
  const ids = allocations.map((a) => a.documentId);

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
      origin: auto?.origin ?? "manual",
      autoDocumentId: auto?.documentId ?? null,
      proof: auto?.proof ?? null,
    })
    .returning({ id: payments.id });

  const rows = ids.length ? await lockDocuments(db, orgId, ids) : [];
  for (const doc of rows) {
    const amount = allocations.find((a) => a.documentId === doc.id)!.amount;
    await assertAllocatable(db, doc, amount, input);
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
        updatedAt: nextUpdatedAt(doc.updatedAt),
      })
      .where(and(eq(documents.orgId, orgId), eq(documents.id, doc.id)));
  }
  return { paymentId: payment.id };
}

/**
 * Voids a payment and takes its allocations back. Locks the payment row first,
 * then its documents in id order, the order recordPayment uses.
 */
async function voidPaymentRows(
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
  const rows = await lockDocuments(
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
        updatedAt: nextUpdatedAt(doc.updatedAt),
      })
      .where(and(eq(documents.orgId, orgId), eq(documents.id, doc.id)));
  }
  await db
    .update(payments)
    .set({ voidedAt: input.now ?? new Date() })
    .where(and(eq(payments.orgId, orgId), eq(payments.id, paymentId)));
  // A doubt asks about this payment; with it undone there is nothing to ask.
  // After the documents are locked, so a link raising one has committed.
  await db
    .update(documentFlags)
    .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED, updatedAt: new Date() })
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.PAYMENT_DOUBTED),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        inArray(
          documentFlags.documentId,
          rows.map((r) => r.id),
        ),
      ),
    );
}

/** Records a payment; a refusal of the database is a DocumentConflictError, never raw SQL. */
export const recordPayment = (
  db: Db,
  input: Parameters<typeof recordPaymentRows>[1],
) => translateDbError(() => recordPaymentRows(db, input));

/**
 * Internal: only automatic-payment.ts marks a payment as automatic, so no
 * caller can write one by mistake.
 */
export const recordPaymentWith = (
  db: Db,
  input: Parameters<typeof recordPaymentRows>[1],
  auto: AutoPayment,
) => translateDbError(() => recordPaymentRows(db, input, auto));

/** Voids a payment; a refusal of the database is a DocumentConflictError. */
export const voidPayment = (
  db: Db,
  input: Parameters<typeof voidPaymentRows>[1],
) => translateDbError(() => voidPaymentRows(db, input));
