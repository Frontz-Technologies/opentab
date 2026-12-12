import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  ACTIVITY_TYPE,
  ENTITY_TYPE,
  INVOICE_STATUS,
  activities,
  invoices,
} from "@/lib/entities";
import { organisations } from "@opentab/db/schema";
import { openBalance } from "@/lib/reports";

// "Mark imported invoices before a date as paid". It changes local payment
// state only: no code here submits, cancels or issues an invoice, or calls
// the tax authority. The same paid columns and activity payload as the
// single-invoice "Mark as paid" are used.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const CHUNK = 1000;

export interface MarkPaidPreview {
  count: number;
  /** Sum of the open balances (after credit notes) in the organisation currency, 2 decimals. */
  total: string;
  /** Oldest and newest issue date in the set; null when it is empty. */
  oldest: string | null;
  newest: string | null;
}

export type MarkPaidResult =
  | { status: "done"; batchId: string; count: number; total: string }
  // Nothing matched any more (second click, other tab, already done).
  | { status: "nothing" }
  // The set differs from the one the user previewed: nothing was written.
  | { status: "changed"; preview: MarkPaidPreview };

/** The one rule for preview and change: the org's unpaid (sent or partly paid) imported sales invoices with an open balance after credit notes. */
function scope(orgId: string, cutoff: string) {
  return and(
    eq(invoices.orgId, orgId),
    eq(invoices.origin, "external"),
    inArray(invoices.status, [INVOICE_STATUS.SENT, INVOICE_STATUS.PARTIAL]),
    sql`${openBalance("invoice")} > 0`,
    lt(invoices.issueDate, cutoff),
  );
}

async function summarise(
  executor: Pick<Tx, "select">,
  orgId: string,
  cutoff: string,
): Promise<MarkPaidPreview> {
  const [row] = await executor
    .select({
      count: sql<number>`count(*)::int`,
      total: sql<string>`coalesce(sum(${openBalance("invoice")} * ${invoices.exchangeRate}), 0)::numeric(14,2)::text`,
      oldest: sql<string | null>`min(${invoices.issueDate})::text`,
      newest: sql<string | null>`max(${invoices.issueDate})::text`,
    })
    .from(invoices)
    .where(scope(orgId, cutoff));
  return row;
}

/** Count and balance of what a confirm with the same date would change. */
export function previewMarkPaid(
  orgId: string,
  cutoff: string,
): Promise<MarkPaidPreview> {
  return summarise(db, orgId, cutoff);
}

/**
 * Marks the previewed invoices as paid in one transaction. The rows are locked
 * first, so a second run waits and then finds nothing. If the set no longer
 * matches what the user saw, nothing is written.
 */
export async function confirmMarkPaid(
  orgId: string,
  userId: string,
  cutoff: string,
  expected: Pick<MarkPaidPreview, "count" | "total">,
): Promise<MarkPaidResult> {
  // Loaded here: the invoicing index pulls in the country providers, which
  // import this module, so a top-level import is a cycle.
  const { paidActivityPayload, paidColumns } = await import("@/lib/invoicing");
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: invoices.id,
        status: invoices.status,
        total: invoices.total,
        amountPaid: invoices.amountPaid,
        currencyCode: invoices.currencyCode,
      })
      .from(invoices)
      .where(scope(orgId, cutoff))
      .orderBy(asc(invoices.id))
      .for("update");
    const current = await summarise(tx, orgId, cutoff);
    if (current.count === 0) return { status: "nothing" };
    // A row that appeared after the lock is not in `rows`: treat it as a change.
    if (
      rows.length !== current.count ||
      current.count !== expected.count ||
      current.total !== expected.total
    ) {
      return { status: "changed", preview: current };
    }

    // Only the locked rows are written, so each one gets its activity row.
    // Chunked to stay under the bind-parameter limit of one statement.
    const now = new Date();
    let written = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const done = await tx
        .update(invoices)
        .set(paidColumns(now))
        .where(
          and(
            scope(orgId, cutoff),
            inArray(
              invoices.id,
              rows.slice(i, i + CHUNK).map((r) => r.id),
            ),
          ),
        )
        .returning({ id: invoices.id });
      written += done.length;
    }
    if (written !== rows.length) tx.rollback();

    const [org] = await tx
      .select({ currency: organisations.defaultCurrency })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const batchId = randomUUID();
    const entries: (typeof activities.$inferInsert)[] = rows.map((r) => ({
      orgId,
      entityType: ENTITY_TYPE.INVOICE,
      entityId: r.id,
      userId,
      type: ACTIVITY_TYPE.INVOICE_PAID,
      payload: {
        ...paidActivityPayload(r),
        batchId,
        cutoff,
        previousAmountPaid: r.amountPaid,
        bulk: true,
      },
    }));
    entries.push({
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
    for (let i = 0; i < entries.length; i += CHUNK) {
      await tx.insert(activities).values(entries.slice(i, i + CHUNK));
    }
    return { status: "done", batchId, ...current };
  });
}
