import { and, eq } from "drizzle-orm";
import {
  inboxItems,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { readStateOf } from "./read-state";

/**
 * Counts open mail files on the Documents to-do list. `waiting` is still being
 * read; every other state needs a person. Scoped to orgId.
 */
export async function countOpenMailFiles(
  orgId: string,
  db: Db,
  now: Date = new Date(),
): Promise<{ waiting: number; needsAttention: number }> {
  const rows = await db
    .select({
      status: inboxItems.status,
      amount: inboxItems.amount,
      rawPayloadJson: inboxItems.rawPayloadJson,
      fetchedAt: inboxItems.fetchedAt,
    })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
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
