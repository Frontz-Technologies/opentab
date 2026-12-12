// Rows stored before purchases were understood hold the business as their
// counterparty. This puts the issuer (the supplier) there, so the Documents
// list and search show it and the sync builds the expense for the right
// supplier. Safe to run again: a row that is right is not written.

import { and, asc, eq, gt, inArray, or, sql } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { normalizeTaxId } from "@/lib/documents";
import { purchaseInvoiceTypes } from "./document-policy";
import { purchaseSupplierOf } from "./purchase-record";

const BATCH = 200;

const issuerName = sql`nullif(trim(${inboundDocuments.rawPayloadJson} -> 'issuer' ->> 'name'), '')`;
const issuerVat = sql`nullif(upper(regexp_replace(coalesce(${inboundDocuments.rawPayloadJson} -> 'issuer' ->> 'vatNumber', ''), '[^A-Za-z0-9]', '', 'g')), '')`;

/**
 * Rows whose stored counterparty differs from the issuer. A first filter only:
 * the exact cleaning (control characters, length, the organisation's own
 * country prefix) is still done in code, so a row this lets through may be
 * found right and left alone.
 */
const maybeWrong = or(
  sql`${inboundDocuments.counterpartyName} is distinct from ${issuerName}`,
  sql`${inboundDocuments.counterpartyTaxId} is distinct from ${issuerVat}`,
);

/** Returns how many rows were corrected. Every query is scoped to `orgId`. */
export async function repairPurchaseSuppliers(orgId: string): Promise<number> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  let repaired = 0;
  let after = "";
  for (;;) {
    const rows = await db
      .select()
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.orgId, orgId),
          eq(
            inboundDocuments.source,
            INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
          ),
          inArray(
            sql`(${inboundDocuments.rawPayloadJson} -> 'invoiceHeader' ->> 'invoiceType')`,
            purchaseInvoiceTypes(),
          ),
          maybeWrong,
          after ? gt(inboundDocuments.id, after) : undefined,
        ),
      )
      .orderBy(asc(inboundDocuments.id))
      .limit(BATCH);
    for (const row of rows) {
      const supplier = purchaseSupplierOf(row);
      if (!supplier) continue;
      const taxId = supplier.taxId
        ? normalizeTaxId(supplier.taxId, org?.countryCode)
        : null;
      if (
        row.counterpartyName === supplier.name &&
        row.counterpartyTaxId === taxId
      ) {
        continue;
      }
      // One row that cannot be written must not stop the others.
      try {
        await db
          .update(inboundDocuments)
          .set({
            counterpartyName: supplier.name,
            counterpartyTaxId: taxId,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(inboundDocuments.id, row.id),
              eq(inboundDocuments.orgId, orgId),
            ),
          );
        repaired++;
      } catch {
        // Left as it was; the next run tries again.
      }
    }
    if (rows.length < BATCH) return repaired;
    after = rows[rows.length - 1]!.id;
  }
}
