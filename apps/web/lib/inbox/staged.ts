import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import {
  documentFlags,
  files,
  fiscalPeriods,
  inboxItems,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  NOT_INVOICE_REASON,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { closedPeriodsOn } from "@/lib/books";
import { itemFileJoin, selectItemsWithFile } from "./item-file";
import { READ_STATE, type StoredReadState } from "./read-state";

export { NOT_INVOICE_REASON };

/** A mailbox row that is still open and has no amount: nobody has read it. */
export const unread = (orgId: string, id: string) =>
  and(
    eq(inboxItems.id, id),
    eq(inboxItems.orgId, orgId),
    eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
    eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
    isNull(inboxItems.amount),
  );

/** Replaces `raw_payload_json.read`, keeping the rest of the payload. */
export const setReadStateSql = (state: StoredReadState) =>
  sql`jsonb_set(coalesce(${inboxItems.rawPayloadJson}, '{}'::jsonb), '{read}', jsonb_build_object('state', ${state}::text, 'at', ${new Date().toISOString()}::text))`;

/** One mailbox row of the organisation, or null for any other id. */
export async function getStagedSource(db: Db, orgId: string, id: string) {
  const [row] = await selectItemsWithFile(db).where(
    and(
      eq(inboxItems.id, id),
      eq(inboxItems.orgId, orgId),
      eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
    ),
  );
  return row ?? null;
}

/**
 * Sets read progress on an unread open row only, so late jobs cannot undo it.
 * With `from`, only matching rows change; no state counts as `pending`. Returns
 * false when it changed nothing.
 */
export async function setReadState(
  db: Db,
  orgId: string,
  id: string,
  state: StoredReadState,
  opts: { from?: readonly StoredReadState[] } = {},
): Promise<boolean> {
  const rows = await db
    .update(inboxItems)
    .set({ rawPayloadJson: setReadStateSql(state), updatedAt: new Date() })
    .where(
      and(
        unread(orgId, id),
        opts.from
          ? sql`coalesce(${inboxItems.rawPayloadJson} -> 'read' ->> 'state', 'pending') in (${sql.join(
              opts.from.map((s) => sql`${s}`),
              sql`, `,
            )})`
          : undefined,
      ),
    )
    .returning({ id: inboxItems.id });
  return rows.length === 1;
}

/**
 * Closes an unread row without an expense; the file stays. Only rows still
 * waiting: a read begun before the user typed its bill, or stored a total for
 * it (`incomplete`), must not close it.
 */
export async function ignoreStagedSource(
  db: Db,
  orgId: string,
  id: string,
  reason: string,
): Promise<boolean> {
  const rows = await db
    .update(inboxItems)
    .set({
      status: INBOX_ITEM_STATUS.IGNORED,
      buildFailure: null,
      ignoreReason: reason,
      updatedAt: new Date(),
    })
    .where(
      and(
        unread(orgId, id),
        sql`coalesce(${inboxItems.rawPayloadJson} -> 'read' ->> 'state', 'pending') in (${READ_STATE.PENDING}, ${READ_STATE.NO_AI}, ${READ_STATE.STOPPED})`,
      ),
    )
    .returning({ id: inboxItems.id });
  return rows.length === 1;
}

/** The newest files judged not to be invoices, for the "Import anyway" list. */
export async function listNotInvoiceSources(db: Db, orgId: string, limit = 20) {
  return db
    .select({
      id: inboxItems.id,
      fileName: files.originalName,
      fetchedAt: inboxItems.fetchedAt,
    })
    .from(inboxItems)
    .innerJoin(files, itemFileJoin)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        eq(inboxItems.status, INBOX_ITEM_STATUS.IGNORED),
        eq(inboxItems.ignoreReason, NOT_INVOICE_REASON),
        isNotNull(files.storedAt),
      ),
    )
    .orderBy(desc(inboxItems.fetchedAt))
    .limit(Math.min(Math.max(limit, 1), 100));
}

/**
 * Ids of stored unread mailbox files idle since before `before`, oldest first,
 * at most `limit`; the caller queues them. `stopped` files are listed at once:
 * the caller asks only while the mailbox is on.
 */
export async function listWaitingSources(
  db: Db,
  orgId: string,
  before: Date,
  limit = 50,
  opts: { includeNoAi?: boolean } = {},
): Promise<string[]> {
  const states: StoredReadState[] = [READ_STATE.PENDING, READ_STATE.STOPPED];
  if (opts.includeNoAi) states.push(READ_STATE.NO_AI);
  const rows = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .innerJoin(files, itemFileJoin)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
        isNull(inboxItems.amount),
        isNotNull(files.storedAt),
        or(
          lt(inboxItems.updatedAt, before),
          sql`${inboxItems.rawPayloadJson} -> 'read' ->> 'state' = ${READ_STATE.STOPPED}`,
        ),
        sql`coalesce(${inboxItems.rawPayloadJson} -> 'read' ->> 'state', 'pending') in (${sql.join(
          states.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(inboxItems.updatedAt)
    .limit(Math.min(Math.max(limit, 1), 200));
  return rows.map((r) => r.id);
}

/** How many times the sweep re-queues a read file that never settled. */
const MAX_SETTLE_TRIES = 5;

const unsettled = (db: Db, orgId: string, before: Date) =>
  and(
    eq(inboxItems.orgId, orgId),
    eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
    eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
    isNotNull(inboxItems.amount),
    isNull(inboxItems.documentId),
    // A credit note is kept for review and never drafted: nothing to retry.
    ne(inboxItems.kind, "supplier_credit"),
    lt(inboxItems.updatedAt, before),
    // Settled once (linked, drafted, flagged or ignored): whatever the user
    // did to the result since, it is not settled again.
    sql`coalesce(${inboxItems.rawPayloadJson} #>> '{read,settled}', '') <> 'true'`,
    sql`${inboxItems.rawPayloadJson} -> 'read' ->> 'state' = ${READ_STATE.DONE}`,
    sql`coalesce((${inboxItems.rawPayloadJson} #>> '{read,tries}')::int, 0) < ${MAX_SETTLE_TRIES}`,
    // A closed month is not tried: its tries would be spent before it reopens.
    notExists(
      db
        .select({ one: sql`1` })
        .from(fiscalPeriods)
        .where(closedPeriodsOn(orgId, inboxItems.issueDate)),
    ),
    // A flag of any status means a person has been or is being asked.
    notExists(
      db
        .select({ one: sql`1` })
        .from(documentFlags)
        .where(eq(documentFlags.inboxItemId, inboxItems.id)),
    ),
  );

/**
 * Takes read, saved files never linked or drafted: marks a try and returns the
 * ids for the caller to queue. Rows tried within `before` or
 * `MAX_SETTLE_TRIES` times stay open. The update
 * repeats the guards, so two sweeps cannot take the same row.
 */
export async function claimUnsettledSources(
  db: Db,
  orgId: string,
  before: Date,
  limit = 50,
): Promise<string[]> {
  const found = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(unsettled(db, orgId, before))
    .orderBy(inboxItems.updatedAt)
    .limit(Math.min(Math.max(limit, 1), 200));
  if (found.length === 0) return [];
  const rows = await db
    .update(inboxItems)
    .set({
      rawPayloadJson: sql`jsonb_set(${inboxItems.rawPayloadJson}, '{read,tries}', to_jsonb(coalesce((${inboxItems.rawPayloadJson} #>> '{read,tries}')::int, 0) + 1))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        unsettled(db, orgId, before),
        inArray(
          inboxItems.id,
          found.map((r) => r.id),
        ),
      ),
    )
    .returning({ id: inboxItems.id });
  return rows.map((r) => r.id);
}

/** Remembers that settling ran to an end, so the sweep never settles it again. */
export async function markSourceSettled(
  db: Db,
  orgId: string,
  id: string,
): Promise<void> {
  await db
    .update(inboxItems)
    .set({
      rawPayloadJson: sql`jsonb_set(coalesce(${inboxItems.rawPayloadJson}, '{}'::jsonb), '{read,settled}', 'true'::jsonb)`,
    })
    .where(
      and(
        eq(inboxItems.id, id),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        sql`${inboxItems.rawPayloadJson} -> 'read' is not null`,
      ),
    );
}

/**
 * Gives back the try that `claimUnsettledSources` took for ids that were never
 * queued (the queue was down), so an outage does not use up the tries.
 */
export async function releaseUnsettledTries(
  db: Db,
  orgId: string,
  ids: readonly string[],
  retryAt: Date,
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(inboxItems)
    .set({
      rawPayloadJson: sql`jsonb_set(${inboxItems.rawPayloadJson}, '{read,tries}', to_jsonb(greatest(coalesce((${inboxItems.rawPayloadJson} #>> '{read,tries}')::int, 0) - 1, 0)))`,
      updatedAt: retryAt,
    })
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        inArray(inboxItems.id, [...ids]),
      ),
    );
}
