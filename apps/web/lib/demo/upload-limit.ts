import { eq, sql } from "drizzle-orm";
import {
  expenseAttachments,
  expenses,
  invoiceAttachments,
  invoices,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** What the stored files of a demo organisation may add up to. */
export const DEMO_UPLOAD_LIMIT_BYTES = 100 * 1024 * 1024;

/**
 * Whether adding `incomingBytes` would take a demo organisation past
 * `DEMO_UPLOAD_LIMIT_BYTES`. Always false for any other organisation.
 */
export async function demoUploadFull(
  db: Db,
  orgId: string,
  incomingBytes: number,
): Promise<boolean> {
  const [org] = await db
    .select({ isDemo: organisations.isDemo })
    .from(organisations)
    .where(eq(organisations.id, orgId))
    .limit(1);
  if (org?.isDemo !== true) return false;

  const [expenseBytes] = await db
    .select({
      total: sql<string>`coalesce(sum(${expenseAttachments.fileSize}), 0)`,
    })
    .from(expenseAttachments)
    .innerJoin(expenses, eq(expenses.id, expenseAttachments.expenseId))
    .where(eq(expenses.orgId, orgId));
  const [invoiceBytes] = await db
    .select({
      total: sql<string>`coalesce(sum(${invoiceAttachments.fileSize}), 0)`,
    })
    .from(invoiceAttachments)
    .innerJoin(invoices, eq(invoices.id, invoiceAttachments.invoiceId))
    .where(eq(invoices.orgId, orgId));
  const held =
    Number(expenseBytes?.total ?? 0) + Number(invoiceBytes?.total ?? 0);
  return held + incomingBytes > DEMO_UPLOAD_LIMIT_BYTES;
}
