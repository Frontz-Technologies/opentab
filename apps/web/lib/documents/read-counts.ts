import { and, eq, isNull, notExists, sql } from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { readStateOf } from "./read-state";

/**
 * How many open mail files nobody has read yet: `waiting` are still being
 * read, `needsAttention` need a person. Same rows and the same `readStateOf`
 * as the to-do list on Documents, so the two pages always agree. Scoped to
 * `orgId`.
 */
export async function countMailboxReads(
  orgId: string,
  now: Date = new Date(),
): Promise<{ waiting: number; needsAttention: number }> {
  const openFlag = db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, inboundDocuments.id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  const rows = await db
    .select({
      status: inboundDocuments.status,
      amount: inboundDocuments.amount,
      rawPayloadJson: inboundDocuments.rawPayloadJson,
      fetchedAt: inboundDocuments.fetchedAt,
    })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        isNull(inboundDocuments.amount),
        notExists(openFlag),
      ),
    );

  let waiting = 0;
  let needsAttention = 0;
  for (const row of rows) {
    const state = readStateOf(row, now);
    if (state === "reading") waiting += 1;
    else if (state !== null) needsAttention += 1;
  }
  return { waiting, needsAttention };
}
