import { and, eq, inArray, or } from "drizzle-orm";
import {
  documentAttachments,
  documentLinks,
  documents,
  paymentAllocations,
  payments,
  type Document,
  type DocumentLink,
  type Payment,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { applyTransition } from "./actions";
import { openBalance } from "./balance";
import {
  assertOwnTarget,
  committedAmount,
  creditedAmount,
  room,
} from "./credits";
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
import { lockDocument, lockDocuments, lockPayments } from "./state";
import { updateDocument, type HeaderChanges } from "./update";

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

/** The payment a person typed that the merge voids, beside the one that stays. */
function typedPaymentLost(
  keep: Side,
  drop: Side,
  stays: "keep" | "drop" | null,
): { stays: Payment; goes: Payment } | null {
  if (!keep.live || !drop.live || stays === null) return null;
  const [kept, goes] =
    stays === "keep" ? [keep.live, drop.live] : [drop.live, keep.live];
  return goes.origin === "manual" ? { stays: kept, goes } : null;
}

/**
 * What a "Same document" card says before the merge: the two payments when one
 * a person typed would be voided, else null. Also null when the payments
 * cannot be merged.
 */
export async function typedPaymentAMergeVoids(
  db: Db,
  orgId: string,
  keepId: string,
  dropId: string,
): Promise<{ stays: Payment; goes: Payment } | null> {
  const side = async (id: string): Promise<Side | null> => {
    const [doc] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, orgId), eq(documents.id, id)));
    if (!doc) return null;
    const held = await activePayments(db, orgId, id);
    return { doc, live: await wholePayment(db, doc, held), history: [] };
  };
  try {
    const keep = await side(keepId);
    const drop = await side(dropId);
    if (!keep || !drop) return null;
    return typedPaymentLost(keep, drop, paymentToKeep(keep, drop));
  } catch (e) {
    if (e instanceof InvalidContentError) return null;
    throw e;
  }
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
 * payments by id, then both documents, the credits on them and the bills they
 * credit in one statement.
 */
async function lockPair(
  db: Db,
  orgId: string,
  ids: [string, string],
): Promise<Map<string, Held[]>> {
  const held = new Map<string, Held[]>();
  for (const id of ids) held.set(id, await activePayments(db, orgId, id));
  const paymentIds = [...held.values()].flat().map((h) => h.payment.id);
  await lockPayments(db, orgId, paymentIds);
  const links = await db
    .select({
      from: documentLinks.fromDocumentId,
      to: documentLinks.toDocumentId,
    })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        or(
          inArray(documentLinks.toDocumentId, ids),
          inArray(documentLinks.fromDocumentId, ids),
        ),
      ),
    );
  const linked = links.flatMap((l) => [l.from, l.to]);
  await lockDocuments(db, orgId, [...ids, ...linked]);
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
  // A credit from a source may be over by the rounding the links allow.
  if (credited.gt(room(keep.doc.payableTotal, "0", true))) {
    refuse("The supplier credits are larger than the bill that stays");
  }
  if (moving && new Money(moving.amount).gt(open)) {
    refuse("The payment does not fit what is open on the bill that stays");
  }
}

/** The credit links that start at a document: what a supplier credit is used for. */
const linksFrom = (db: Db, orgId: string, documentId: string) =>
  db
    .select()
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        eq(documentLinks.fromDocumentId, documentId),
      ),
    );

/**
 * The newer supplier credit's links go to the older one, which must be unused
 * and large enough for them; else the two stay apart.
 */
async function moveOwnLinks(db: Db, keep: Document, drop: Document) {
  const { orgId } = keep;
  const moving = await linksFrom(db, orgId, drop.id);
  if (moving.length === 0) return;
  if ((await linksFrom(db, orgId, keep.id)).length > 0) {
    refuse("Both supplier credits are linked to bills");
  }
  const used = new Money(await committedAmount(db, orgId, drop.id));
  if (used.gt(room(keep.payableTotal, "0", true))) {
    refuse("The supplier credit that stays is smaller than what is linked");
  }
  for (const link of moving) {
    const target = await lockDocument(db, orgId, link.toDocumentId);
    await assertOwnTarget(db, keep, target);
  }
  await db
    .update(documentLinks)
    .set({ fromDocumentId: keep.id })
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        inArray(
          documentLinks.id,
          moving.map((l) => l.id),
        ),
      ),
    );
}

const summed = (a: string | null, b: string | null) =>
  a === null || b === null ? (a ?? b) : new Money(a).plus(b).toFixed(2);

/** One credit's link to the newer bill, moved; its two parts become one link. */
async function moveLinkTo(db: Db, link: DocumentLink, keepId: string) {
  const { orgId, fromDocumentId } = link;
  const [held] = await db
    .select()
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        eq(documentLinks.fromDocumentId, fromDocumentId),
        eq(documentLinks.toDocumentId, keepId),
      ),
    );
  const own = and(
    eq(documentLinks.orgId, orgId),
    eq(documentLinks.id, link.id),
  );
  if (!held) {
    await db.update(documentLinks).set({ toDocumentId: keepId }).where(own);
    return;
  }
  await db.delete(documentLinks).where(own);
  await db
    .update(documentLinks)
    .set({ amount: summed(held.amount, link.amount) })
    .where(and(eq(documentLinks.orgId, orgId), eq(documentLinks.id, held.id)));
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
  const onDrop = await db
    .select()
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        eq(documentLinks.toDocumentId, drop.id),
      ),
    );
  for (const link of onDrop) await moveLinkTo(db, link, keep.id);
  await moveOwnLinks(db, keep, drop);
  const changes: HeaderChanges = {};
  if (!keep.number && drop.number) changes.number = drop.number;
  if (!keep.categoryId && drop.categoryId) changes.categoryId = drop.categoryId;
  if (!keep.notes && drop.notes) changes.notes = drop.notes;
  // A due date before the older bill's own date would be refused.
  if (!keep.dueDate && drop.dueDate && drop.dueDate >= keep.issueDate) {
    changes.dueDate = drop.dueDate;
  }
  if (Object.keys(changes).length > 0) {
    await updateDocument(db, { orgId, documentId: keep.id, changes });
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

/** The two payments a person was shown and confirmed: one stays, one is voided. */
export type ConfirmedPayments = { staysId: string; goesId: string };

/** A payment the merge wrote again on the bill that stays: its old and new id. */
export type MovedPayment = { from: string; to: string };

/**
 * "Same document" on two bills: `dropId` (the newer) is voided as a duplicate
 * and everything on it goes to `keepId`, or nothing moves. A payment that would
 * not fit, part payments, another currency or a closed period are refused.
 * `between` runs once the pair is checked and before the newer is voided, for
 * what lives outside the books (records, cards). A payment a person typed is
 * voided only when `confirmed` names it and the one that stays. Runs in the
 * caller's transaction.
 */
export async function mergeBills(
  db: Db,
  input: {
    orgId: string;
    keepId: string;
    dropId: string;
    confirmed?: ConfirmedPayments;
  },
  between?: () => Promise<void>,
): Promise<MovedPayment | null> {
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
  const lost = typedPaymentLost(keep, drop, stays);
  const { confirmed } = input;
  if (
    lost &&
    (lost.goes.id !== confirmed?.goesId || lost.stays.id !== confirmed.staysId)
  ) {
    throw new InvalidContentError(
      "unconfirmed_payment",
      "The merge voids a payment a person typed",
    );
  }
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
  if (!moving) return null;
  const now = await lockDocument(db, orgId, keepId);
  const { paymentId } = await payAgain(db, now, moving);
  return { from: moving.id, to: paymentId };
}
