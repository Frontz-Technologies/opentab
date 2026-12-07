import { and, eq } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { readStateOf } from "./read-state";

/**
 * How many open mail files are on the Documents to-do list: `waiting` are
 * still being read, every other one needs a person (unread, a credit note, a
 * possible duplicate). The state is `readStateOf`, as on Documents. Scoped to
 * `orgId`.
 */
export async function countOpenMailFiles(
  orgId: string,
  now: Date = new Date(),
): Promise<{ waiting: number; needsAttention: number }> {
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
      ),
    );

  let waiting = 0;
  let needsAttention = 0;
  for (const row of rows) {
    if (readStateOf(row, now) === "reading") waiting += 1;
    else needsAttention += 1;
  }
  return { waiting, needsAttention };
}
