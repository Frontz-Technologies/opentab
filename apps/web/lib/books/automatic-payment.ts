import { and, eq } from "drizzle-orm";
import { payments } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { isPayableKind, openBalance } from "./balance";
import { creditedAmount } from "./credits";
import { DIRECTION, isRecordStatus, type Kind } from "./kinds";
import { Money } from "./money";
import { paymentRate, recordPaymentWith } from "./payments";
import { lockDocument } from "./state";

/**
 * Why a payment is made without a person: the tax authority's record says cash
 * or card, or a file shows it was paid (its words).
 */
export type AutoProof =
  { origin: "record" } | { origin: "file"; proof: string };

/**
 * The one writer of an automatic payment: the whole open balance on the
 * document's date at the document's rate. Nothing is written for a credit, a
 * document that had an automatic payment before (also a void one), one with a
 * payment already, or nothing open. Runs in the caller's transaction.
 */
export async function recordAutomaticPayment(
  db: Db,
  input: { orgId: string; documentId: string; paid: AutoProof },
): Promise<{ paymentId: string } | null> {
  const { orgId, documentId, paid } = input;
  const doc = await lockDocument(db, orgId, documentId);
  if (!isPayableKind(doc.kind) || !isRecordStatus(doc.status)) return null;
  // A void one counts: what a person undid is never paid again by itself.
  const [before] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(eq(payments.orgId, orgId), eq(payments.autoDocumentId, documentId)),
    )
    .limit(1);
  if (before || !new Money(doc.paidTotal).isZero()) return null;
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
