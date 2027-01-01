import { and, eq } from "drizzle-orm";
import { orgCurrencyOf } from "@/lib/books";
import {
  inboxItems,
  INBOX_ITEM_SOURCE,
  type InboxItem,
} from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import { type DraftPlan } from "./draft-expense";
import { billRate } from "./bill-draft";
import type { PrepareFromRow } from "./draft-source-record";
import { isUuid } from "./ids";
import { prepareBillOfRow } from "./settle-purchase";
import { planSourceBill } from "./source-bill";

/** A plan and the version of the record it was made from. */
export type RecordPlan = (
  DraftPlan | Extract<Awaited<ReturnType<PrepareFromRow>>, { refused: string }>
) & { plannedAt: Date };

/**
 * What the bill of a stored record will hold. It may ask for a rate over the
 * network, so it runs before the write, outside any transaction. Null when
 * `wanted` says the record does not need one.
 */
export async function planRecord(
  orgId: string,
  inboxItemId: string,
  prepare: PrepareFromRow,
  wanted: (row: InboxItem) => boolean,
): Promise<RecordPlan | null> {
  if (!isUuid(inboxItemId)) return null;
  const found = await inOrg({ orgId }, async (db) => {
    const [row] = await db
      .select()
      .from(inboxItems)
      .where(and(eq(inboxItems.id, inboxItemId), eq(inboxItems.orgId, orgId)));
    // A file nobody read has no amount to book.
    if (!row || !wanted(row) || !row.issueDate || !row.amount) return null;
    const record = { ...row, issueDate: row.issueDate };
    return { row, record, base: await orgCurrencyOf(db, orgId) };
  });
  if (!found) return null;
  // Network calls: after the scope closed.
  const { row } = found;
  const plannedAt = row.updatedAt;
  if (!(await billRate(found.base, row.currency, found.record.issueDate))) {
    return { refused: "currency", plannedAt };
  }
  // A tax record is built from its own lines; a mailed file has none.
  if (row.source === INBOX_ITEM_SOURCE.MAILBOX) {
    return { ...(await prepareBillOfRow(row)), plannedAt };
  }
  const read = await prepare(row);
  const plan = "refused" in read ? read : await planSourceBill(row, read);
  return { ...plan, plannedAt };
}
