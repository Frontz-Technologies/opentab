// View model for the myDATA settings page: last sync and pending work. Read
// only, org-scoped, no network; lenient parsing survives damaged rows.

import { z } from "zod";
import { and, count, eq, inArray } from "drizzle-orm";
import {
  connectorSyncStates,
  inboxItems,
  INBOX_ITEM_SOURCE,
  type InboxItemSource,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { getPdfCoverage, type PdfCoverage } from "@/lib/document-fetch";
import { listExceptions, type ExceptionKind, companyToday } from "@/lib/inbox";
import { inOrg } from "@/lib/tenancy";
import { parseCursor } from "./cursor";
import { describeSyncError, type SyncErrorView } from "./describe-error";
import { MYDATA_CONNECTOR, type MydataConnector } from "./sync-state";

type SyncDirection = "received" | "transmitted";
export type SyncPhase = "never" | "running" | "ok" | "error";

/** No run writes for this long: a started run is taken as stopped. */
const RUNNING_STALE_MS = 10 * 60 * 1000;

const DIRECTIONS: {
  direction: SyncDirection;
  connector: MydataConnector;
  source: InboxItemSource;
}[] = [
  {
    direction: "received",
    connector: MYDATA_CONNECTOR.received,
    source: INBOX_ITEM_SOURCE.MYDATA_RECEIVED,
  },
  {
    direction: "transmitted",
    connector: MYDATA_CONNECTOR.transmitted,
    source: INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
  },
];

/** The kinds on the documents list that come from the sync. */
const WAITING_KINDS = [
  "unprocessed_source_record",
  "open_flag",
  "received_missing_pdf",
  "issued_missing_pdf",
] as const satisfies readonly ExceptionKind[];

type WaitingKind = (typeof WAITING_KINDS)[number];

const num = z.number().int().min(0).catch(0);
const countsSchema = z.object({
  created: num,
  createdCredit: num,
  linked: num,
  flagged: num,
  unmatched: num,
  beforeStart: num,
  wouldCreate: num,
  wouldLink: num,
  ignored: z.record(z.string(), num).catch({}),
  failedTotal: num,
  rejectedTotal: num,
  rejected: z
    .array(z.object({ mark: z.string().nullable().catch(null) }))
    .catch([]),
});

const MARK = /^\d{1,19}$/;
const MAX_MARKS = 20;

interface DirectionStatus {
  direction: SyncDirection;
  created: number;
  createdCredit: number;
  linked: number;
  /** Raised a flag or left for the user. */
  needsAttention: number;
  beforeStart: number;
  wouldCreate: number;
  wouldLink: number;
  ignored: number;
  failed: number;
  unreadable: number;
  unreadableMarks: string[];
  /** Documents stored since connecting, not only the last run. */
  total: number;
}

export interface SyncStatus {
  phase: SyncPhase;
  lastSuccessAt: Date | null;
  error: SyncErrorView | null;
  startDate: string;
  moreHistory: boolean;
  /** A document could not be read and "Sync now" can still try it again. */
  needsReread: boolean;
  /** Only directions that have a finished run: a missing one is left out. */
  directions: DirectionStatus[];
  waiting: { kind: WaitingKind; count: number }[];
  pdf: PdfCoverage;
}

interface StateRow {
  lastStartedAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
  updatedAt: Date;
}

/**
 * The error to show. A failed run writes its error on every direction, but a
 * direction that never ran cannot clear it: once another direction has run,
 * its stored error is not shown.
 */
function currentError(rows: StateRow[]): string | null {
  const ran = rows.filter((r) => r.lastStartedAt);
  return (ran.length ? ran : rows).find((r) => r.lastError)?.lastError ?? null;
}

/** A run started, none finished since (a failed one stores its error), and it wrote lately. */
function hasRunningRun(rows: StateRow[], now: Date): boolean {
  return rows.some(
    (r) =>
      r.lastStartedAt &&
      !r.lastError &&
      (!r.lastSuccessAt || r.lastStartedAt > r.lastSuccessAt) &&
      now.getTime() - r.updatedAt.getTime() < RUNNING_STALE_MS,
  );
}

/** `running` is derived; a stored error is shown first, whether or not a run is going. */
export function deriveSyncPhase(
  rows: StateRow[],
  now: Date = new Date(),
): SyncPhase {
  if (currentError(rows)) return "error";
  if (hasRunningRun(rows, now)) return "running";
  return rows.some((r) => r.lastSuccessAt) ? "ok" : "never";
}

/** True while a run of this organisation started, has not finished and has stored no error: a failed run stores its error and counts as finished. */
export async function isSyncRunning(
  db: Db,
  orgId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .select()
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        inArray(
          connectorSyncStates.connector,
          DIRECTIONS.map((d) => d.connector),
        ),
      ),
    );
  return hasRunningRun(rows, now);
}

/**
 * A document was set aside and is still unread, when either:
 * - the cursor holds replayFrom (scheduled runs reset the counts, so only the
 *   cursor remembers it);
 * - the last chain's counts show a record with no usable MARK, which holds the
 *   baseline; follow-up runs keep it counted until the next new chain.
 */
function hasUnreadDocuments(row: {
  cursorJson: unknown;
  lastCountsJson: unknown;
}): boolean {
  if (parseCursor(row.cursorJson)?.replayFrom) return true;
  const counts = countsSchema.safeParse(row.lastCountsJson);
  return counts.success && counts.data.rejected.some((r) => r.mark === null);
}

function directionStatus(
  direction: SyncDirection,
  rawCounts: unknown,
  total: number,
): DirectionStatus | null {
  const parsed = countsSchema.safeParse(rawCounts);
  if (!parsed.success) return null;
  const c = parsed.data;
  return {
    direction,
    created: c.created,
    createdCredit: c.createdCredit,
    linked: c.linked,
    needsAttention: c.flagged + c.unmatched,
    beforeStart: c.beforeStart,
    wouldCreate: c.wouldCreate,
    wouldLink: c.wouldLink,
    ignored: Object.values(c.ignored).reduce((a, b) => a + b, 0),
    failed: c.failedTotal,
    unreadable: c.rejectedTotal,
    unreadableMarks: c.rejected
      .flatMap((r) => (r.mark && MARK.test(r.mark) ? [r.mark] : []))
      .slice(0, MAX_MARKS),
    total,
  };
}

async function loadTotals(db: Db, orgId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ source: inboxItems.source, n: count() })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        inArray(
          inboxItems.source,
          DIRECTIONS.map((d) => d.source),
        ),
      ),
    )
    .groupBy(inboxItems.source);
  return new Map(rows.map((r) => [r.source, r.n]));
}

async function loadWaiting(db: Db, orgId: string) {
  const rows = await listExceptions(orgId, {}, db);
  return WAITING_KINDS.map((kind) => ({
    kind,
    count: rows.filter((r) => r.kind === kind).length,
  })).filter((w) => w.count > 0);
}

export async function getSyncStatus(
  orgId: string,
  now: Date = new Date(),
): Promise<SyncStatus> {
  const [{ states, totals, today, waiting }, pdf] = await Promise.all([
    inOrg(
      { orgId },
      async (db) => ({
        states: await db
          .select()
          .from(connectorSyncStates)
          .where(
            and(
              eq(connectorSyncStates.orgId, orgId),
              inArray(
                connectorSyncStates.connector,
                DIRECTIONS.map((d) => d.connector),
              ),
            ),
          ),
        totals: await loadTotals(db, orgId),
        today: await companyToday(db, orgId, now),
        waiting: await loadWaiting(db, orgId),
      }),
      { readOnly: true },
    ),
    getPdfCoverage(orgId),
  ]);
  // Received first: it is the direction that exists today.
  const rows = DIRECTIONS.flatMap((d) => {
    const row = states.find((s) => s.connector === d.connector);
    return row ? [{ ...d, row }] : [];
  });
  const plain = rows.map((r) => r.row);
  const lastError = currentError(plain);
  const received = rows.find((r) => r.direction === "received")?.row;
  const cursor = parseCursor(received?.cursorJson);
  const times = plain.flatMap((r) =>
    r.lastSuccessAt ? [r.lastSuccessAt] : [],
  );

  return {
    phase: deriveSyncPhase(plain, now),
    lastSuccessAt: times.length
      ? new Date(Math.max(...times.map((t) => t.getTime())))
      : null,
    error: lastError ? describeSyncError(lastError) : null,
    startDate: cursor?.startDate ?? `${today.slice(0, 4)}-01-01`,
    moreHistory: cursor?.continuation != null,
    needsReread: plain.some(hasUnreadDocuments),
    directions: rows.flatMap((r) => {
      const d = directionStatus(
        r.direction,
        r.row.lastCountsJson,
        totals.get(r.source) ?? 0,
      );
      return d ? [d] : [];
    }),
    waiting,
    pdf,
  };
}
