import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { ACTIVITY_TYPE, activities, invoices } from "@/lib/entities";
import { documents, users } from "@opentab/db/schema";
import type { Kind } from "@/lib/books";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";

// Read side of confirmMarkPaid: batches of imported invoices marked paid.
// Queries are org-scoped, so another org's batch id finds nothing.

const BATCH_LIST_LIMIT = 10;
const BATCH_PAGE_SIZE = 50;

export interface BulkBatch {
  batchId: string;
  createdAt: Date;
  /** Name of the user who confirmed, or null if they were deleted. */
  by: string | null;
  cutoff: string;
  count: number;
  total: string;
  /** Currency of `total` when the batch was made; null for a batch from before it was stored. */
  currency: string | null;
}

export interface BatchInvoice {
  id: string;
  number: string | null;
  client: string;
  total: string;
  currency: string;
}

/** The latest batches of the organisation, newest first. */
export async function listBulkBatches(orgId: string): Promise<BulkBatch[]> {
  const rows = await db
    .select({
      batchId: activities.entityId,
      createdAt: activities.createdAt,
      by: users.name,
      payload: activities.payload,
    })
    .from(activities)
    .leftJoin(users, eq(users.id, activities.userId))
    .where(
      and(
        eq(activities.orgId, orgId),
        eq(activities.type, ACTIVITY_TYPE.MYDATA_BULK_PAID),
      ),
    )
    .orderBy(desc(activities.createdAt))
    .limit(BATCH_LIST_LIMIT);
  return rows.map((r) => ({
    batchId: r.batchId,
    createdAt: r.createdAt,
    by: r.by,
    cutoff: String(r.payload?.cutoff ?? ""),
    count: Number(r.payload?.count ?? 0),
    total: String(r.payload?.total ?? "0.00"),
    currency:
      typeof r.payload?.currency === "string" ? r.payload.currency : null,
  }));
}

/** One page of the invoices a batch marked as paid, and how many there are. */
export async function listBatchInvoices(
  orgId: string,
  batchId: string,
  page: number,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<{ invoices: BatchInvoice[]; total: number }> {
  const inBatch = and(
    eq(activities.orgId, orgId),
    eq(
      activities.type,
      documentKinds.includes("invoice")
        ? ACTIVITY_TYPE.DOCUMENT_PAID
        : ACTIVITY_TYPE.INVOICE_PAID,
    ),
    sql`${activities.payload}->>'batchId' = ${batchId}`,
  );
  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(activities)
    .where(inBatch);
  if (documentKinds.includes("invoice")) {
    return {
      total,
      invoices: await db
        .select({
          id: documents.id,
          number: documents.number,
          client: sql<string>`coalesce(${documents.counterpartyName}, '')`,
          total: documents.taxInclusiveTotal,
          currency: documents.currencyCode,
        })
        .from(activities)
        .innerJoin(
          documents,
          and(
            eq(documents.id, activities.entityId),
            eq(documents.orgId, orgId),
            eq(documents.kind, "invoice"),
          ),
        )
        .where(inBatch)
        .orderBy(asc(documents.number), asc(documents.id))
        .limit(BATCH_PAGE_SIZE)
        .offset((Math.max(page, 1) - 1) * BATCH_PAGE_SIZE),
    };
  }
  const rows = await db
    .select({
      id: invoices.id,
      number: invoices.invoiceNumber,
      client: invoices.contactName,
      total: invoices.total,
      currency: invoices.currencyCode,
    })
    .from(activities)
    .innerJoin(
      invoices,
      and(eq(invoices.id, activities.entityId), eq(invoices.orgId, orgId)),
    )
    .where(inBatch)
    .orderBy(asc(invoices.invoiceNumber), asc(invoices.id))
    .limit(BATCH_PAGE_SIZE)
    .offset((Math.max(page, 1) - 1) * BATCH_PAGE_SIZE);
  return { invoices: rows, total };
}
