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
  fiscalPeriods,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { closedPeriodsOn } from "@/lib/books";
import { db } from "@/lib/db";
import { READ_STATE, type StoredReadState } from "./read-state";
import { SOURCE_RECORD_KIND } from "./types";

/** `ignore_reason` of a file the model judged not to be an invoice. */
export const NOT_INVOICE_REASON = "not_invoice";

/** A mailbox row that is still open and has no amount: nobody has read it. */
export const unread = (orgId: string, id: string) =>
  and(
    eq(inboundDocuments.id, id),
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
    isNull(inboundDocuments.amount),
  );

/** Replaces `raw_payload_json.read`, keeping the rest of the payload. */
export const setReadStateSql = (state: StoredReadState) =>
  sql`jsonb_set(coalesce(${inboundDocuments.rawPayloadJson}, '{}'::jsonb), '{read}', jsonb_build_object('state', ${state}::text, 'at', ${new Date().toISOString()}::text))`;

/** One mailbox row of the organisation, or null for any other id. */
export async function getStagedSource(orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, id),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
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
  orgId: string,
  id: string,
  state: StoredReadState,
  opts: { from?: readonly StoredReadState[] } = {},
): Promise<boolean> {
  const rows = await db
    .update(inboundDocuments)
    .set({ rawPayloadJson: setReadStateSql(state), updatedAt: new Date() })
    .where(
      and(
        unread(orgId, id),
        opts.from
          ? sql`coalesce(${inboundDocuments.rawPayloadJson} -> 'read' ->> 'state', 'pending') in (${sql.join(
              opts.from.map((s) => sql`${s}`),
              sql`, `,
            )})`
          : undefined,
      ),
    )
    .returning({ id: inboundDocuments.id });
  return rows.length === 1;
}

/**
 * Closes an unread row without an expense; the file stays. Only rows still
 * waiting: a read begun before the import must not close a row the user
 * imported anyway (`incomplete`).
 */
export async function ignoreStagedSource(
  orgId: string,
  id: string,
  reason: string,
): Promise<boolean> {
  const rows = await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      buildFailure: null,
      ignoreReason: reason,
      updatedAt: new Date(),
    })
    .where(
      and(
        unread(orgId, id),
        sql`coalesce(${inboundDocuments.rawPayloadJson} -> 'read' ->> 'state', 'pending') in (${READ_STATE.PENDING}, ${READ_STATE.NO_AI}, ${READ_STATE.STOPPED})`,
      ),
    )
    .returning({ id: inboundDocuments.id });
  return rows.length === 1;
}

/**
 * "Import anyway": marks a file judged not an invoice unreadable, with no
 * second model call. The guard makes a double click act once; false for other
 * rows and orgs.
 */
export async function importNotInvoice(
  orgId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      ignoreReason: null,
      rawPayloadJson: setReadStateSql(READ_STATE.INCOMPLETE),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, id),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        eq(inboundDocuments.ignoreReason, NOT_INVOICE_REASON),
        isNull(inboundDocuments.amount),
        // A file removed after its retention cannot be imported.
        isNotNull(inboundDocuments.filePath),
      ),
    )
    .returning({ id: inboundDocuments.id });
  return rows.length === 1;
}

/** The newest files judged not to be invoices, for the "Import anyway" list. */
export async function listNotInvoiceSources(orgId: string, limit = 20) {
  return db
    .select({
      id: inboundDocuments.id,
      fileName: inboundDocuments.fileName,
      fetchedAt: inboundDocuments.fetchedAt,
    })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        eq(inboundDocuments.ignoreReason, NOT_INVOICE_REASON),
        isNotNull(inboundDocuments.filePath),
      ),
    )
    .orderBy(desc(inboundDocuments.fetchedAt))
    .limit(Math.min(Math.max(limit, 1), 100));
}

/**
 * Ids of stored unread mailbox files idle since before `before`, oldest first,
 * at most `limit`; the caller queues them. `stopped` files are listed at once:
 * the caller asks only while the mailbox is on.
 */
export async function listWaitingSources(
  orgId: string,
  before: Date,
  limit = 50,
  opts: { includeNoAi?: boolean } = {},
): Promise<string[]> {
  const states: StoredReadState[] = [READ_STATE.PENDING, READ_STATE.STOPPED];
  if (opts.includeNoAi) states.push(READ_STATE.NO_AI);
  const rows = await db
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        isNull(inboundDocuments.amount),
        isNotNull(inboundDocuments.filePath),
        or(
          lt(inboundDocuments.updatedAt, before),
          sql`${inboundDocuments.rawPayloadJson} -> 'read' ->> 'state' = ${READ_STATE.STOPPED}`,
        ),
        sql`coalesce(${inboundDocuments.rawPayloadJson} -> 'read' ->> 'state', 'pending') in (${sql.join(
          states.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(inboundDocuments.updatedAt)
    .limit(Math.min(Math.max(limit, 1), 200));
  return rows.map((r) => r.id);
}

/** How many times the sweep re-queues a read file that never settled. */
const MAX_SETTLE_TRIES = 5;

const unsettled = (orgId: string, before: Date) =>
  and(
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
    isNotNull(inboundDocuments.amount),
    isNull(inboundDocuments.matchedExpenseId),
    isNull(inboundDocuments.documentId),
    // A credit note is kept for review and never drafted: nothing to retry.
    ne(inboundDocuments.kind, SOURCE_RECORD_KIND.CREDIT_NOTE),
    lt(inboundDocuments.updatedAt, before),
    // Settled once (linked, drafted, flagged or ignored): whatever the user
    // did to the result since, it is not settled again.
    sql`coalesce(${inboundDocuments.rawPayloadJson} #>> '{read,settled}', '') <> 'true'`,
    sql`${inboundDocuments.rawPayloadJson} -> 'read' ->> 'state' = ${READ_STATE.DONE}`,
    sql`coalesce((${inboundDocuments.rawPayloadJson} #>> '{read,tries}')::int, 0) < ${MAX_SETTLE_TRIES}`,
    // A closed month is not tried: its tries would be spent before it reopens.
    notExists(
      db
        .select({ one: sql`1` })
        .from(fiscalPeriods)
        .where(closedPeriodsOn(orgId, inboundDocuments.issueDate)),
    ),
    // A flag of any status means a person has been or is being asked.
    notExists(
      db
        .select({ one: sql`1` })
        .from(documentFlags)
        .where(eq(documentFlags.inboundDocumentId, inboundDocuments.id)),
    ),
  );

/**
 * Takes read, saved files never linked or drafted: marks a try and returns the
 * ids for the caller to queue. Rows tried within `before` or
 * `MAX_SETTLE_TRIES` times stay open. The update
 * repeats the guards, so two sweeps cannot take the same row.
 */
export async function claimUnsettledSources(
  orgId: string,
  before: Date,
  limit = 50,
): Promise<string[]> {
  const found = await db
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(unsettled(orgId, before))
    .orderBy(inboundDocuments.updatedAt)
    .limit(Math.min(Math.max(limit, 1), 200));
  if (found.length === 0) return [];
  const rows = await db
    .update(inboundDocuments)
    .set({
      rawPayloadJson: sql`jsonb_set(${inboundDocuments.rawPayloadJson}, '{read,tries}', to_jsonb(coalesce((${inboundDocuments.rawPayloadJson} #>> '{read,tries}')::int, 0) + 1))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        unsettled(orgId, before),
        inArray(
          inboundDocuments.id,
          found.map((r) => r.id),
        ),
      ),
    )
    .returning({ id: inboundDocuments.id });
  return rows.map((r) => r.id);
}

/** Remembers that settling ran to an end, so the sweep never settles it again. */
export async function markSourceSettled(
  orgId: string,
  id: string,
): Promise<void> {
  await db
    .update(inboundDocuments)
    .set({
      rawPayloadJson: sql`jsonb_set(coalesce(${inboundDocuments.rawPayloadJson}, '{}'::jsonb), '{read,settled}', 'true'::jsonb)`,
    })
    .where(
      and(
        eq(inboundDocuments.id, id),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        sql`${inboundDocuments.rawPayloadJson} -> 'read' is not null`,
      ),
    );
}

/**
 * Gives back the try that `claimUnsettledSources` took for ids that were never
 * queued (the queue was down), so an outage does not use up the tries.
 */
export async function releaseUnsettledTries(
  orgId: string,
  ids: readonly string[],
  retryAt: Date,
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(inboundDocuments)
    .set({
      rawPayloadJson: sql`jsonb_set(${inboundDocuments.rawPayloadJson}, '{read,tries}', to_jsonb(greatest(coalesce((${inboundDocuments.rawPayloadJson} #>> '{read,tries}')::int, 0) - 1, 0)))`,
      updatedAt: retryAt,
    })
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        inArray(inboundDocuments.id, [...ids]),
      ),
    );
}
