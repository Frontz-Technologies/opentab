import { eq } from "drizzle-orm";
import { documents, invoices } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** Sample data goes in only when the organisation holds no document and no old invoice. */
export async function hasNoBusinessRows(
  db: Db,
  orgId: string,
): Promise<boolean> {
  const [oldInvoice] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(eq(invoices.orgId, orgId))
    .limit(1);
  const [document] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.orgId, orgId))
    .limit(1);
  return !oldInvoice && !document;
}
