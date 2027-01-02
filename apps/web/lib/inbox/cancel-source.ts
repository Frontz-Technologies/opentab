// A source's cancellation voids a sale issued elsewhere, payments too; anything
// else gets a card. Safe to repeat. Nothing is sent to the tax authority.

import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { createLogger } from "@/lib/logging";
import {
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  documentFlags,
  documents,
  inboxItems,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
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
  lockPayments,
  voidPayment,
} from "@/lib/books";
import { takeOrgTurn, OrgLockTimeoutError } from "./lock";
import { settleableRows } from "./settleable";

/**
 * `person`: a card decides (our own document, a shared payment, another kind).
 * `waiting`: a closed period. `replaced`: another record keeps the document.
 */
type SaleOutcome =
  "voided" | "already" | "person" | "waiting" | "gone" | "replaced";

const log = createLogger("inbox-cancel-source");

/** The cancellation the tax office stated for a record, as its row keeps it. */
export const CANCEL_IN_PAYLOAD = sql<
  string | null
>`${inboxItems.rawPayloadJson} ->> 'cancelledByMark'`;

/** Keeps the cancellation on the record's row, before anything acts on it. */
async function storeCancellation(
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

/** A cancellation card that a person decides, open or answered: none that waits. */
export const decidingCard = () =>
  and(
    eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
    isNull(sql`${documentFlags.detailJson} ->> 'waiting'`),
  );

/**
 * A stated cancellation not yet answered on the document (`documents`): its row
 * carries the mark, or a card is open. "Mark all as paid" leaves these out.
 */
export const cancelPending = (db: Pick<Db, "select">): SQL => {
  const card = (where: SQL | undefined) =>
    db
      .select({ one: sql`1` })
      .from(documentFlags)
      .where(and(eq(documentFlags.orgId, documents.orgId), where));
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
            notExists(
              card(
                and(
                  eq(documentFlags.inboxItemId, inboxItems.id),
                  ne(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
                  decidingCard(),
                ),
              ),
            ),
          ),
        ),
    ),
    exists(
      card(
        and(
          eq(documentFlags.documentId, documents.id),
          eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
          eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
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
async function cancelSaleDocument(
  tx: Db,
  orgId: string,
  documentId: string,
  inboxItemId: string,
): Promise<SaleOutcome> {
  const first = await activePayments(tx, orgId, documentId);
  await lockPayments(
    tx,
    orgId,
    first.map((p) => p.id),
  );
  let doc;
  try {
    doc = await lockDocument(tx, orgId, documentId);
  } catch (e) {
    if (e instanceof DocumentNotFoundError) return "gone";
    throw e;
  }
  if (doc.deletedAt) return "gone";
  const sale = doc.kind === "invoice" || doc.kind === "credit_note";
  if (doc.status === "void") return "already";
  if (doc.issuer !== "external" || !sale) return "person";
  // Issued again under the same number: the copy still live is the sale.
  const [live] = await tx
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.documentId, documentId),
        ne(inboxItems.id, inboxItemId),
        inArray(inboxItems.source, [
          INBOX_ITEM_SOURCE.MYDATA_RECEIVED,
          INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
        ]),
        isNull(CANCEL_IN_PAYLOAD),
      ),
    )
    .limit(1);
  if (live) return "replaced";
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
 * Keeps a closed period's cancellation with a card; `closeWaiting` closes it.
 * True when the card is new.
 */
async function keepWaiting(
  db: Db,
  orgId: string,
  inboxItemId: string,
  documentId: string,
): Promise<boolean> {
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
  if (card) return false;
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
  return true;
}

/** A void sale has no amount left to ask about. */
const closeAmountCards = (db: Db, orgId: string, documentId: string) =>
  db
    .update(documentFlags)
    .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED, updatedAt: new Date() })
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.documentId, documentId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );

/** A record held because it conflicted with an external sale now void is settled again. */
export async function settleConflicts(
  db: Db,
  orgId: string,
  documentId: string,
) {
  const freed = db
    .select({ one: sql`1` })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, documentId),
        inArray(documents.kind, ["invoice", "credit_note"]),
        eq(documents.issuer, "external"),
        eq(documents.status, "void"),
      ),
    );
  const held = await db
    .delete(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.documentId, documentId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.NUMBER_CONFLICT),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        exists(freed),
      ),
    )
    .returning({ inboxItemId: documentFlags.inboxItemId });
  const ids = held.flatMap((f) => (f.inboxItemId ? [f.inboxItemId] : []));
  if (ids.length === 0) return;
  await db
    .update(inboxItems)
    .set({ toBeSettled: true, updatedAt: new Date() })
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        inArray(inboxItems.id, ids),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
      ),
    );
}

/** The cancelled record leaves the document to the live one. */
const letGo = (db: Db, orgId: string, inboxItemId: string) =>
  db
    .update(inboxItems)
    .set({
      status: INBOX_ITEM_STATUS.IGNORED,
      documentId: null,
      toBeSettled: false,
      // The provider's IGNORE_REASON.CANCELLED_IN_SOURCE.
      ignoreReason: "cancelled_in_source",
      updatedAt: new Date(),
    })
    .where(and(eq(inboxItems.id, inboxItemId), eq(inboxItems.orgId, orgId)));

/** Closes the card of a waiting cancellation; a card a person has to decide is left open. */
async function closeWaiting(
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

/**
 * Raises `cancelled_in_source`, once per source row, open or handled. A card
 * that waited becomes one a person decides. True when it wrote.
 */
export async function flagCancelled(
  db: Db,
  orgId: string,
  target: { inboxItemId: string; documentId?: string },
): Promise<boolean> {
  const [existing] = await db
    .select({ id: documentFlags.id, detail: documentFlags.detailJson })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, target.inboxItemId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
      ),
    )
    .limit(1);
  if (existing) {
    if (!(existing.detail as { waiting?: string } | null)?.waiting) {
      return false;
    }
    await db
      .update(documentFlags)
      .set({
        status: DOCUMENT_FLAG_STATUS.OPEN,
        detailJson: null,
        updatedAt: new Date(),
      })
      .where(
        and(eq(documentFlags.id, existing.id), eq(documentFlags.orgId, orgId)),
      );
    return true;
  }
  const added = await db
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE,
      inboxItemId: target.inboxItemId,
      documentId: target.documentId ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: documentFlags.id });
  return added.length > 0;
}

export type Cancelled =
  | { kind: "voided"; documentId: string }
  | { kind: "waiting" | "carded" | "answered" | "unchanged" | "failed" };

/** Applies a stored cancellation to the row's bill or sale, or to the row alone. */
export async function cancelRow(
  db: Db,
  orgId: string,
  inboxItemId: string,
  documentId: string | null,
): Promise<Cancelled> {
  const unchanged = { kind: "unchanged" } as const;
  const carded = { kind: "carded" } as const;
  // A card a person decides, open or answered, is left to them.
  const [decided] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItemId),
        decidingCard(),
      ),
    )
    .limit(1);
  if (decided) return unchanged;
  if (!documentId) {
    const wrote = await flagCancelled(db, orgId, { inboxItemId });
    return wrote ? carded : unchanged;
  }
  const outcome = await db.transaction((tx) =>
    cancelSaleDocument(tx, orgId, documentId, inboxItemId),
  );
  if (outcome === "waiting") {
    const isNew = await keepWaiting(db, orgId, inboxItemId, documentId);
    return isNew ? { kind: "waiting" } : unchanged;
  }
  if (outcome === "person" || outcome === "gone") {
    const wrote = await flagCancelled(db, orgId, { inboxItemId, documentId });
    return wrote ? carded : unchanged;
  }
  await closeWaiting(db, orgId, inboxItemId);
  if (outcome === "replaced") {
    await letGo(db, orgId, inboxItemId);
    return { kind: "answered" };
  }
  if (outcome === "voided") await closeAmountCards(db, orgId, documentId);
  if (outcome === "voided" || outcome === "already") {
    await settleConflicts(db, orgId, documentId);
  }
  return outcome === "voided" ? { kind: "voided", documentId } : unchanged;
}

/**
 * Stores and applies a stated cancellation. A record a run still books is left
 * to it, unless `gaveUp`. Null for a row that is not there.
 */
export async function cancelInTurn(
  db: Db,
  orgId: string,
  inboxItemId: string,
  mark: string | undefined,
  gaveUp: boolean,
): Promise<Cancelled | null> {
  await takeOrgTurn(db, orgId);
  if (mark) await storeCancellation(db, orgId, inboxItemId, mark);
  const own = and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, inboxItemId));
  const [row] = await db
    .select({
      status: inboxItems.status,
      documentId: inboxItems.documentId,
      mark: CANCEL_IN_PAYLOAD,
    })
    .from(inboxItems)
    .where(own);
  if (!row) return null;
  const unchanged = { kind: "unchanged" } as const;
  if (!row.mark || row.status === INBOX_ITEM_STATUS.IGNORED) return unchanged;
  if (!row.documentId) {
    if (row.status !== INBOX_ITEM_STATUS.UNMATCHED) return unchanged;
    const [later] = gaveUp
      ? []
      : await db
          .select({ id: inboxItems.id })
          .from(inboxItems)
          .where(and(own, settleableRows(orgId)));
    if (later) return unchanged;
  }
  try {
    // A savepoint: a failure keeps the stored mark, and a later run retries.
    return await db.transaction((tx) =>
      cancelRow(tx, orgId, inboxItemId, row.documentId),
    );
  } catch (e) {
    if (e instanceof OrgLockTimeoutError) throw e;
    log.warn("cancellation not applied", { orgId, inboxItemId });
    return { kind: "failed" };
  }
}
