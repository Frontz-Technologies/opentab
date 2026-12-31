import { and, eq } from "drizzle-orm";
import {
  inboundDocuments,
  paymentAllocations,
  INBOUND_DOCUMENT_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { savedPaymentDemand, savedPaymentQuote } from "./incomplete";
import { SOURCE_RECORD_KIND } from "./types";

/**
 * Whether to ask "Paid on the date of the document?": the bill came with a
 * receipt that asks for nothing, and it never had a payment (one a person
 * undid is an answer). The words of the file, when some were read. Whether
 * anything is open is the caller's to know. Null: do not ask.
 */
export async function asksPaidOnDocumentDate(
  db: Db,
  orgId: string,
  billId: string,
): Promise<{ quote: string | null } | null> {
  const [paid] = await db
    .select({ id: paymentAllocations.id })
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        eq(paymentAllocations.documentId, billId),
      ),
    )
    .limit(1);
  if (paid) return null;
  const rows = await db
    .select({
      kind: inboundDocuments.kind,
      payload: inboundDocuments.rawPayloadJson,
    })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.documentId, billId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
      ),
    );
  if (rows.some((r) => savedPaymentDemand(r.payload))) return null;
  const receipt = rows.find((r) => r.kind === SOURCE_RECORD_KIND.RECEIPT);
  return receipt ? { quote: savedPaymentQuote(receipt.payload) } : null;
}
