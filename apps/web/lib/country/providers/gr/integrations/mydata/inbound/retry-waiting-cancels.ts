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
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import { createLogger } from "@/lib/logging";
import { CANCEL_IN_PAYLOAD, decidingCard } from "./cancel-sale-document";
import { applyCancelledTarget, failureCode } from "./record-dispatch";

const log = createLogger("mydata-retry-cancels");

/**
 * Linked records with a cancellation and a live document that no person decides,
 * oldest first, a batch at a time. One that throws never stops the rest.
 */
export async function retryWaitingCancels(orgId: string): Promise<void> {
  const rows = await inOrg({ orgId }, (db) =>
    db
      .select({
        id: inboxItems.id,
        documentId: inboxItems.documentId,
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
          isNotNull(CANCEL_IN_PAYLOAD),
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
                  decidingCard(),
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
      await applyCancelledTarget(orgId, {
        inboxItemId: row.id,
        documentId: row.documentId!,
      });
    } catch (err) {
      log.warn("waiting cancel failed", { code: failureCode(err) });
    }
  }
}
