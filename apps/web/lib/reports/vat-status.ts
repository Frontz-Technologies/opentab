import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { REVENUE_INVOICE_STATUSES } from "./basis";
import { OWED_KINDS, docScope, revenueCounts } from "./document-sql";
import { inList, invoiceCounts, rowsOf, type DbInstance } from "./sql";

/**
 * True when the business reclaims VAT, so expenses show net. vat_registered
 * decides; null means detect (any issued invoice charged VAT). A missing org
 * gives false.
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
      ) OR EXISTS (
        SELECT 1 FROM document d
        WHERE ${docScope("sale", orgId, null, null, OWED_KINDS)}
          AND ${revenueCounts(orgId)}
          AND d.vat_total > 0
      )
    END AS reclaims_vat
    FROM organisation o
    WHERE o.id = ${orgId}
  `);
  const row = rowsOf(result)[0];
  return row ? row.reclaims_vat === true : false;
}
