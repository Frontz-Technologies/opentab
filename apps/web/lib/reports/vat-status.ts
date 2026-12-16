import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { REVENUE_INVOICE_STATUSES } from "./basis";
import { inList, invoiceCounts, rowsOf, type DbInstance } from "./sql";

/**
 * Does this business reclaim VAT on its purchases? If yes, expenses in the
 * reports are shown without VAT. If no, VAT paid is a cost and expenses keep
 * the full amount.
 *
 * `organisation.vat_registered` decides when it is set. When it is null the
 * answer is detected: the business has issued at least one invoice that
 * charged VAT. An org that does not exist gives false.
 */
export async function resolveReclaimsVat(
  orgId: string,
  dbInstance: DbInstance = db,
): Promise<boolean> {
  const result = await dbInstance.execute(sql`
    SELECT CASE
      WHEN o.vat_registered IS NOT NULL THEN o.vat_registered
      ELSE EXISTS (
        SELECT 1 FROM invoice i
        WHERE i.org_id = o.id
          AND ${invoiceCounts("i", inList(REVENUE_INVOICE_STATUSES))}
          AND i.tax_amount::numeric > 0
      )
    END AS reclaims_vat
    FROM organisation o
    WHERE o.id = ${orgId}
  `);
  const row = rowsOf(result)[0];
  return row ? row.reclaims_vat === true : false;
}
