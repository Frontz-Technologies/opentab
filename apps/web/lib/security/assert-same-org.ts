import { and, eq, inArray } from "drizzle-orm";
import {
  contacts,
  documents,
  expenseCategories,
  files,
  invoices,
  products,
} from "@opentab/db/schema";
import { db as defaultDb } from "@/lib/db";
import type { Db } from "@opentab/db";

/**
 * Verifies cross-table FK ids belong to the session's org before a write.
 * Throws Error("cross-org-access"); callers propagate it or catch it. Per-table
 * wrappers: generic drizzle Table constraints are awkward.
 */

const CROSS_ORG = "cross-org-access";

export async function assertContactInOrg(
  db: Db,
  id: string,
  orgId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.orgId, orgId)))
    .limit(1);
  if (!row) throw new Error(CROSS_ORG);
}

export async function assertExpenseCategoryInOrg(
  db: Db,
  id: string,
  orgId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: expenseCategories.id })
    .from(expenseCategories)
    .where(
      and(eq(expenseCategories.id, id), eq(expenseCategories.orgId, orgId)),
    )
    .limit(1);
  if (!row) throw new Error(CROSS_ORG);
}

export async function assertInvoiceInOrg(
  db: Db,
  id: string,
  orgId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)))
    .limit(1);
  if (!row) throw new Error(CROSS_ORG);
}

export async function assertDocumentInOrg(
  db: Db,
  id: string,
  orgId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, id), eq(documents.orgId, orgId)))
    .limit(1);
  if (!row) throw new Error(CROSS_ORG);
}

export async function assertFileInOrg(
  db: Db,
  id: string,
  orgId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.id, id), eq(files.orgId, orgId)))
    .limit(1);
  if (!row) throw new Error(CROSS_ORG);
}

/**
 * Batch variant for line-item arrays — one query for N productIds.
 * Empty / all-null id lists are no-ops.
 */
export async function assertProductsInOrg(
  db: Db,
  ids: string[],
  orgId: string,
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: products.id })
    .from(products)
    .where(and(inArray(products.id, ids), eq(products.orgId, orgId)));
  // Compare against unique input ids — duplicates in `ids` shouldn't
  // require duplicate rows.
  const found = new Set(rows.map((r) => r.id));
  for (const id of ids) {
    if (!found.has(id)) throw new Error(CROSS_ORG);
  }
}

/**
 * Sentinel exported so tests and callers can match on it without
 * relying on string equality of the message.
 */
export const CROSS_ORG_ACCESS_ERROR = CROSS_ORG;
