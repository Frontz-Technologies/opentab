import { and, eq } from "drizzle-orm";
import { invoices } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isExternalInvoice } from "./assert-not-external";

/**
 * True when `invoiceId` is an invoice of the org issued in another system. A
 * credit note on it would credit a document this org never issued.
 */
export async function isExternalParent(
  orgId: string,
  invoiceId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ origin: invoices.origin })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)));
  return row ? isExternalInvoice(row) : false;
}
