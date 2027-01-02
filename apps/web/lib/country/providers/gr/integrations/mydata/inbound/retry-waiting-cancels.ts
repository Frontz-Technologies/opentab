// The last step of a run: stated cancellations that were not acted on.

import {
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  ne,
  notExists,
  sql,
} from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import { createLogger } from "@/lib/logging";
import type { SourceRecords } from "@opentab/country-kit";
import { failureCode } from "./record-dispatch";

const log = createLogger("mydata-retry-cancels");

/**
 * Linked records with a cancellation and a live document that no person decides,
 * oldest first, a batch at a time. One that throws never stops the rest; a busy
 * turn leaves them all to the next run.
 */
export async function retryWaitingCancels(
  orgId: string,
  records: SourceRecords,
): Promise<void> {
  const rows = await inOrg({ orgId }, (db) =>
    db
      .select({
        id: inboxItems.id,
      })
      .from(inboxItems)
      .innerJoin(
        documents,
        and(
          eq(documents.orgId, inboxItems.orgId),
          eq(documents.id, inboxItems.documentId),
        ),
      )
      .where(
        and(
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.status, INBOX_ITEM_STATUS.MATCHED),
          isNotNull(sql`${inboxItems.rawPayloadJson} ->> 'cancelledByMark'`),
          ne(documents.status, "void"),
          isNull(documents.deletedAt),
          notExists(
            db
              .select({ one: sql`1` })
              .from(documentFlags)
              .where(
                and(
                  eq(documentFlags.orgId, orgId),
                  eq(documentFlags.inboxItemId, inboxItems.id),
                  // A card a person decides, not one that waits.
                  eq(
                    documentFlags.kind,
                    DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE,
                  ),
                  isNull(sql`${documentFlags.detailJson} ->> 'waiting'`),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(inboxItems.updatedAt))
      .limit(200),
  );
  for (const row of rows) {
    try {
      if ((await records.cancel(row.id)).kind === "busy") return;
    } catch (err) {
      log.warn("waiting cancel failed", { code: failureCode(err) });
    }
  }
}
