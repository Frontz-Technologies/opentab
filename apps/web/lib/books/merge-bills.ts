import { and, asc, eq, inArray } from "drizzle-orm";
import {
  documentAttachments,
  documentLinks,
  paymentAllocations,
  payments,
  type Document,
  type Payment,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { applyTransition } from "./actions";
import { openBalance } from "./balance";
import { creditedAmount } from "./credits";
import { InvalidContentError } from "./errors";
import { PURCHASE_KINDS } from "./basis";
import type { Kind } from "./kinds";
import { Money } from "./money";
import { activePayments, wholePayment, type Held } from "./paid-on";
import {
  paymentRate,
  recordPayment,
  recordPaymentWith,
  voidPayment,
} from "./payments";
import { assertPeriodOpen } from "./period";
import { lockDocument, lockDocuments } from "./state";
import { updateDocumentHeader, type HeaderChanges } from "./update";

const refuse = (message: string): never => {
  throw new InvalidContentError("cannot_merge", message);
};

type Side = { doc: Document; live: Payment | null; history: Payment[] };

/**
 * Which payment the bill that stays ends up with. What a person typed wins over
 * an automatic one, else the older bill's stays; a payment a person undid on
 * either side is not brought back by the other side's automatic one.
 */
function paymentToKeep(keep: Side, drop: Side): "keep" | "drop" | null {
  const k = keep.live;
  const d = drop.live;
  const automatic = (p: Payment) => p.origin !== "manual";
  if (k && d) {
    if (automatic(k) && !automatic(d)) return "drop";
    // Two payments of one purchase are one payment only at one amount.
    if (!new Money(k.amount).eq(d.amount)) {
      refuse("Both bills are paid, with different amounts");
    }
    return "keep";
  }
  const undone = (side: Side) =>
    !side.live && side.history.some((p) => automatic(p) && !!p.voidedAt);
  if (k) return automatic(k) && undone(drop) ? null : "keep";
  if (!d) return null;
  // An automatic payment is never written on a bill that ever had one.
  return !automatic(d) || keep.history.length === 0 ? "drop" : null;
}

/** Every payment ever allocated to the document, void ones too. */
const historyOf = async (db: Db, orgId: string, documentId: string) =>
  (
    await db
      .select({ payment: payments })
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
        ),
      )
  ).map((r) => r.payment);

/**
 * The locks of a merge, in the order every writer takes them: both bills'
 * payments by id, then both bills and the credits on them in one statement.
 */
async function lockPair(
  db: Db,
  orgId: string,
  ids: [string, string],
): Promise<Map<string, Held[]>> {
  const held = new Map<string, Held[]>();
  for (const id of ids) held.set(id, await activePayments(db, orgId, id));
  const paymentIds = [...held.values()].flat().map((h) => h.payment.id);
  if (paymentIds.length > 0) {
    await db
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.orgId, orgId), inArray(payments.id, paymentIds)))
      .orderBy(asc(payments.id))
      .for("update");
  }
  const credits = await db
    .select({ id: documentLinks.fromDocumentId })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        inArray(documentLinks.toDocumentId, ids),
      ),
    );
  await lockDocuments(db, orgId, [...ids, ...credits.map((c) => c.id)]);
  // A payment made while we waited cannot be locked in order any more.
  for (const id of ids) {
    const now = await activePayments(db, orgId, id);
    if (now.some((h) => !paymentIds.includes(h.payment.id))) {
      throw new InvalidContentError(
        "changed_elsewhere",
        "A bill was paid while the two were being merged",
      );
    }
    held.set(id, now);
  }
  return held;
}

async function sideOf(
  db: Db,
  orgId: string,
  id: string,
  held: Held[],
): Promise<Side> {
  const doc = await lockDocument(db, orgId, id);
  if (
    !PURCHASE_KINDS.includes(doc.kind as Kind) ||
    doc.status !== "booked" ||
    doc.deletedAt
  ) {
    refuse("Only two booked bills can be merged");
  }
  return {
    doc,
    live: await wholePayment(db, doc, held),
    history: await historyOf(db, orgId, id),
  };
}

/** Refuses a merge whose credits or payment do not fit the bill that stays. */
async function assertFits(
  db: Db,
  keep: Side,
  drop: Side,
  moving: Payment | null,
): Promise<void> {
  const { orgId } = keep.doc;
  const credits = [
    await creditedAmount(db, orgId, keep.doc.id),
    await creditedAmount(db, orgId, drop.doc.id),
  ];
  const open = openBalance({
    payableTotal: keep.doc.payableTotal,
    paidTotal: "0",
    credits,
  });
  const credited = credits.reduce((sum, c) => sum.plus(c), new Money(0));
  if (credited.gt(keep.doc.payableTotal)) {
    refuse("The supplier credits are larger than the bill that stays");
  }
  if (moving && new Money(moving.amount).gt(open)) {
    refuse("The payment does not fit what is open on the bill that stays");
  }
}

/** Files, credit links and the empty header fields go to the bill that stays. */
async function moveContents(db: Db, keep: Document, drop: Document) {
  const { orgId } = keep;
  const of = (id: string) =>
    and(
      eq(documentAttachments.orgId, orgId),
      eq(documentAttachments.documentId, id),
    );
  const mine = await db
    .select({ fileId: documentAttachments.fileId })
    .from(documentAttachments)
    .where(of(keep.id));
  if (mine.length > 0) {
    await db.delete(documentAttachments).where(
      and(
        of(drop.id),
        inArray(
          documentAttachments.fileId,
          mine.map((f) => f.fileId),
        ),
      ),
    );
  }
  await db
    .update(documentAttachments)
    .set({ documentId: keep.id })
    .where(of(drop.id));
  await db
    .update(documentLinks)
    .set({ toDocumentId: keep.id })
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        eq(documentLinks.toDocumentId, drop.id),
      ),
    );
  const changes: HeaderChanges = {};
  if (!keep.number && drop.number) changes.number = drop.number;
  if (!keep.categoryId && drop.categoryId) changes.categoryId = drop.categoryId;
  if (Object.keys(changes).length > 0) {
    await updateDocumentHeader(db, { orgId, documentId: keep.id, changes });
  }
}

/** Writes the other bill's payment on the bill that stays, as it was made. */
async function payAgain(db: Db, keep: Document, payment: Payment) {
  const foreign = (await paymentRate(db, keep)) !== null;
  const input = {
    orgId: keep.orgId,
    direction: "out" as const,
    paidOn: payment.paidOn,
    amount: payment.amount,
    currencyCode: payment.currencyCode,
    exchangeRate: foreign ? payment.exchangeRate : null,
    meansCode: payment.meansCode,
    reference: payment.reference,
    notes: payment.notes,
    contactId: keep.contactId,
    allocations: [{ documentId: keep.id, amount: payment.amount }],
  };
  if (payment.origin === "manual") return recordPayment(db, input);
  return recordPaymentWith(db, input, {
    origin: payment.origin as "record" | "file",
    documentId: keep.id,
    proof: payment.proof,
  });
}

/**
 * "Same document" on two bills: `dropId` (the newer) is voided as a duplicate
 * and everything on it goes to `keepId`, or nothing moves. A payment that would
 * not fit, part payments, another currency or a closed period are refused.
 * `between` runs once the pair is checked and before the newer is voided, for
 * what lives outside the books (records, cards). Runs in the caller's
 * transaction.
 */
export async function mergeBills(
  db: Db,
  input: { orgId: string; keepId: string; dropId: string },
  between?: () => Promise<void>,
): Promise<void> {
  const { orgId, keepId, dropId } = input;
  if (keepId === dropId) refuse("A bill is not merged with itself");
  const held = await lockPair(db, orgId, [keepId, dropId]);
  const keep = await sideOf(db, orgId, keepId, held.get(keepId)!);
  const drop = await sideOf(db, orgId, dropId, held.get(dropId)!);
  if (keep.doc.kind !== drop.doc.kind) refuse("Only two bills of one kind");
  if (keep.doc.currencyCode !== drop.doc.currencyCode) {
    refuse("The bills are in different currencies");
  }
  await assertPeriodOpen(db, orgId, [keep.doc.issueDate, drop.doc.issueDate]);
  const stays = paymentToKeep(keep, drop);
  const moving = stays === "drop" ? drop.live : null;
  await assertFits(db, keep, drop, moving);

  if (drop.live) await voidPayment(db, { orgId, paymentId: drop.live.id });
  if (keep.live && stays !== "keep") {
    await voidPayment(db, { orgId, paymentId: keep.live.id });
  }
  await moveContents(db, keep.doc, drop.doc);
  await between?.();
  await applyTransition(db, {
    orgId,
    documentId: dropId,
    action: "void",
    voidReason: "duplicate",
  });
  if (moving) {
    const now = await lockDocument(db, orgId, keepId);
    await payAgain(db, now, moving);
  }
}
