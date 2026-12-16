import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  INBOUND_DOCUMENT_LINK_METHOD,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { linkDocumentToInvoice } from "./link";
import { isExactSale } from "./match-invoice";

/**
 * Links an issued record to the invoice the match found. The match read the
 * invoice before this link, so the exact-sale rule (`isExactSale`) is checked
 * again under the invoice lock: an edit or a cancellation in between gives
 * `"differs"`, and nothing is linked. Only a match made on that rule is
 * re-checked; a MARK is an identity.
 */
export async function linkSale(
  orgId: string,
  row: InboundDocument,
  invoiceId: string,
  method: string,
) {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return db.transaction((tx) =>
    linkDocumentToInvoice(
      tx,
      orgId,
      row.id,
      invoiceId,
      method,
      method === INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT
        ? (invoice) => isExactSale(row, invoice, org?.countryCode)
        : undefined,
    ),
  );
}
