// "Mark all as paid" for sales issued elsewhere that are stored in `document`:
// one payment each over its open balance. Local payment state only: never
// submits, cancels or issues anything, or calls the tax authority.

import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, isNull, lt, not, sql } from "drizzle-orm";
import { documents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db } from "@/lib/db";
import { recordActivityInTx } from "@/lib/activities";
import {
  PeriodClosedError,
  lockDocuments,
  openBalanceSql,
  recordPayment,
} from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { cancelPending } from "./cancel-sale-document";

const open = openBalanceSql("document");

export interface MarkPaidPreview {
  count: number;
  /** Sum of the open balances (after credit notes) in the organisation currency, 2 decimals. */
  total: string;
  /** Oldest and newest issue date in the set; null when it is empty. */
  oldest: string | null;
  newest: string | null;
  /** Which invoices and open amounts the set holds; confirming refuses another set. */
  fingerprint?: string;
}

export type MarkPaidResult =
  | { status: "done"; batchId: string; count: number; total: string }
  // Nothing matched any more (second click, other tab, already done).
  | { status: "nothing" }
  // The set differs from the one the user previewed: nothing was written.
  | { status: "changed"; preview: MarkPaidPreview }
  // Today lies in a closed period: nothing was written.
  | { status: "period_closed" };

/**
 * The one rule for preview and change. An invoice whose cancellation waits is
 * left out: it is about to be voided. Only sales synced from the tax authority
 * (origin `integration` of `mydata`): CSV imports are also issuer `external`
 * but were never sent, so they stay out of this set.
 */
const scope = (db: Pick<Db, "select">, orgId: string, cutoff: string) =>
  and(
    eq(documents.orgId, orgId),
    eq(documents.kind, "invoice"),
    eq(documents.issuer, "external"),
    eq(documents.origin, "integration"),
    eq(documents.integration, "mydata"),
    eq(documents.status, "issued"),
    isNull(documents.deletedAt),
    lt(documents.issueDate, cutoff),
    sql`${open} > 0`,
    not(cancelPending(db)),
  );

/** Which invoices, and their open amounts: a swap that keeps count and total is still a change. */
const fingerprintOf = (rows: { id: string; open: string }[]) =>
  createHash("sha256")
    .update(rows.map((r) => `${r.id}:${r.open}`).join("|"))
    .digest("hex");

async function previewWith(
  reader: Pick<Db, "select">,
  orgId: string,
  cutoff: string,
): Promise<MarkPaidPreview> {
  const [row] = await reader
    .select({
      count: sql<number>`count(*)::int`,
      total: sql<string>`coalesce(sum(${open} * ${documents.exchangeRate}), 0)::numeric(14,2)::text`,
      oldest: sql<string | null>`min(${documents.issueDate})::text`,
      newest: sql<string | null>`max(${documents.issueDate})::text`,
    })
    .from(documents)
    .where(scope(reader, orgId, cutoff));
  const chosen = await reader
    .select({ id: documents.id, open: sql<string>`${open}::text` })
    .from(documents)
    .where(scope(reader, orgId, cutoff))
    .orderBy(asc(documents.id));
  return { ...row, fingerprint: fingerprintOf(chosen) };
}

/** Count and balance of what a confirm with the same date would change. */
export function previewMarkPaid(
  orgId: string,
  cutoff: string,
): Promise<MarkPaidPreview> {
  return previewWith(db, orgId, cutoff);
}

/**
 * Pays the previewed invoices in one transaction, dated `today` in the user's
 * time zone. The documents lock first (ids in order), so a second run waits and
 * finds nothing; the set is read again under the lock and must equal the
 * preview, else nothing is written.
 */
export async function confirmMarkPaid(
  orgId: string,
  userId: string,
  cutoff: string,
  expected: Pick<MarkPaidPreview, "count" | "total" | "fingerprint">,
  /** `today`: the user's date, for the payments. */
  { today }: { today: string },
): Promise<MarkPaidResult> {
  try {
    return await db.transaction(async (tx) => {
      const candidates = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(scope(tx, orgId, cutoff))
        .orderBy(asc(documents.id));
      const locked = new Set(
        candidates.length === 0
          ? []
          : (
              await lockDocuments(
                tx,
                orgId,
                candidates.map((c) => c.id),
              )
            ).map((d) => d.id),
      );
      const rows = await tx
        .select({
          id: documents.id,
          open: sql<string>`${open}::text`,
          currencyCode: documents.currencyCode,
          exchangeRate: documents.exchangeRate,
        })
        .from(documents)
        .where(scope(tx, orgId, cutoff))
        .orderBy(asc(documents.id));
      const current = await previewWith(tx, orgId, cutoff);
      if (current.count === 0) return { status: "nothing" } as const;
      // A document that came into the set after the lock is a change too.
      if (
        rows.length !== current.count ||
        rows.some((r) => !locked.has(r.id)) ||
        current.count !== expected.count ||
        current.total !== expected.total ||
        current.fingerprint !== expected.fingerprint
      ) {
        return { status: "changed", preview: current } as const;
      }
      const batchId = randomUUID();
      for (const r of rows) {
        const { paymentId } = await recordPayment(tx, {
          orgId,
          direction: "in",
          paidOn: today,
          amount: r.open,
          currencyCode: r.currencyCode,
          exchangeRate: r.exchangeRate,
          meansCode: null,
          allocations: [{ documentId: r.id, amount: r.open }],
        });
        await recordActivityInTx(tx, {
          orgId,
          entityType: ENTITY_TYPE.DOCUMENT,
          entityId: r.id,
          userId,
          type: ACTIVITY_TYPE.DOCUMENT_PAID,
          payload: {
            kind: "invoice",
            amount: r.open,
            currency: r.currencyCode,
            paymentId,
            batchId,
            cutoff,
            bulk: true,
          },
        });
      }
      const [org] = await tx
        .select({ currency: organisations.defaultCurrency })
        .from(organisations)
        .where(eq(organisations.id, orgId));
      await recordActivityInTx(tx, {
        orgId,
        entityType: ENTITY_TYPE.IMPORT,
        entityId: batchId,
        userId,
        type: ACTIVITY_TYPE.MYDATA_BULK_PAID,
        payload: {
          count: current.count,
          total: current.total,
          // `total` is in the organisation currency of today; keep which.
          currency: org?.currency ?? null,
          cutoff,
        },
      });
      return { status: "done", batchId, ...current } as const;
    });
  } catch (e) {
    if (e instanceof PeriodClosedError) return { status: "period_closed" };
    throw e;
  }
}
