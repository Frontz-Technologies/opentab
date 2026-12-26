// The last step of a run for cancellations that waited for a closed period.

import { and, asc, eq, isNotNull, isNull, notExists, sql } from "drizzle-orm";
import {
  documentFlags,
  documents,
  DOCUMENT_FLAG_KIND,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { applyCancelledTarget, failureCode } from "./record-dispatch";

const log = createLogger("mydata-retry-cancels");

/**
 * The last step of a run: sale documents whose source cancellation waited (a
 * closed period) are tried again, oldest first, a batch at a time. Rows that
 * already have a card of a person are left alone; the card of a waiting one is
 * closed when it goes through. One that throws never stops the rows behind it.
 */
export async function retryWaitingCancels(
  db: Db,
  orgId: string,
): Promise<void> {
  const rows = await db
    .select({
      id: inboundDocuments.id,
      documentId: inboundDocuments.documentId,
    })
    .from(inboundDocuments)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, inboundDocuments.orgId),
        eq(documents.id, inboundDocuments.documentId),
      ),
    )
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED),
        isNotNull(
          sql`${inboundDocuments.rawPayloadJson} ->> 'cancelledByMark'`,
        ),
        eq(documents.issuer, "external"),
        eq(documents.status, "issued"),
        notExists(
          db
            .select({ one: sql`1` })
            .from(documentFlags)
            .where(
              and(
                eq(documentFlags.orgId, orgId),
                eq(documentFlags.inboundDocumentId, inboundDocuments.id),
                eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
                isNull(sql`${documentFlags.detailJson} ->> 'waiting'`),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(inboundDocuments.updatedAt))
    .limit(200);
  for (const row of rows) {
    try {
      await applyCancelledTarget(orgId, {
        inboundDocumentId: row.id,
        documentId: row.documentId!,
      });
    } catch (err) {
      log.warn("waiting cancel failed", { code: failureCode(err) });
    }
  }
}
