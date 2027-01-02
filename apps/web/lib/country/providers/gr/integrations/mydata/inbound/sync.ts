// A crash before the cursor save refetches the page, and each MARK still lands
// once. Read-only: never submits, cancels or issues.

import { companyToday } from "@/lib/inbox";
import { createLogger } from "@/lib/logging";
import { inOrg } from "@/lib/tenancy";
import type {
  IntegrationSyncTrigger,
  SourceRecords,
} from "@opentab/country-kit";
import type { MyDataConfig } from "@opentab/country-gr/mydata";
import { emptyCounts, mergeCounts, type SyncCounts } from "./counts";
import {
  accountKeyFor,
  cursorForIdentity,
  dropContinuation,
  usableContinuation,
  type MydataCursor,
} from "./cursor";
import { nextCursorAfterPage, restartFromGivenUp } from "./cursor-advance";
import { loadMydataConfig } from "./credentials";
import { MydataInboundError } from "@opentab/country-gr/mydata";
import { processPage } from "./page-processor";
import type { RecordContext } from "./record-dispatch";
import { completeUnfinished, linkWaitingCredits } from "./repair";
import { REQUEST_LIMITS, requestPage } from "@opentab/country-gr/mydata";
import { mydataTransport } from "../transport";
import {
  finishRun,
  isAuthBlocked,
  markRunStarted,
  MYDATA_CONNECTOR,
  readLastCounts,
  readSyncState,
  saveCursor,
  type MydataConnector,
} from "./sync-state";
import type { MydataReadOperation } from "@opentab/country-gr/mydata";
import type { RequestedDocPage } from "@opentab/country-gr/mydata";

export { setStartDate } from "./start-date";

const log = createLogger("mydata-sync");

type MydataSyncStatus =
  | "completed"
  | "partial"
  | "rate_limited"
  | "credentials_removed"
  | "auth_blocked"
  | "superseded";

export interface MydataSyncResult {
  status: MydataSyncStatus;
  /** The run stopped at its page cap and a follow-up run is needed. */
  more: boolean;
}

interface Direction {
  direction: RecordContext["direction"];
  connector: MydataConnector;
  operation: MydataReadOperation;
}

// Two chains per organisation, each with its own cursor and state row. Both
// operations are GET reads.
const DIRECTIONS: Direction[] = [
  {
    direction: "received",
    connector: MYDATA_CONNECTOR.received,
    operation: "RequestDocs",
  },
  {
    direction: "transmitted",
    connector: MYDATA_CONNECTOR.transmitted,
    operation: "RequestTransmittedDocs",
  },
];

/** Sandbox runs only read and count, unless an operator turns writes on. */
function sandboxWritesEnabled(): boolean {
  const v = process.env.MYDATA_SANDBOX_WRITE;
  return v === "1" || v === "true";
}

const defaultStartDate = async (orgId: string) => {
  const today = await inOrg({ orgId }, (db) => companyToday(db, orgId));
  return `${today.slice(0, 4)}-01-01`;
};

async function configOrNull(orgId: string): Promise<MyDataConfig | null> {
  try {
    return await inOrg({ orgId }, (db) => loadMydataConfig(db, orgId));
  } catch (err) {
    if (err instanceof MydataInboundError && err.code === "no_credentials") {
      return null;
    }
    throw err;
  }
}

interface RunState {
  orgId: string;
  dir: Direction;
  ctx: RecordContext;
  cursor: MydataCursor;
  /** Revision the next save must find. */
  expectedRev: number | null;
}

const tokenKey = (c: { nextPartitionKey: string; nextRowKey: string }) =>
  JSON.stringify([c.nextPartitionKey, c.nextRowKey]);

interface PageLoop {
  /** Continuation tokens met in this chain, to catch a paging loop. */
  seen: Set<string>;
  /** The saved token was already dropped once in this run. */
  restarted: boolean;
}

/**
 * A refused token is dropped once per run; null tells the caller to retry from
 * the same baseline.
 */
async function fetchPage(
  run: RunState,
  config: MyDataConfig,
  loop: PageLoop,
): Promise<RequestedDocPage | null> {
  const token = usableContinuation(run.cursor, Date.now());
  if (run.cursor.continuation && !token) {
    run.cursor = dropContinuation(run.cursor);
  }
  if (token) loop.seen.add(tokenKey(token));
  try {
    return await requestPage(mydataTransport, config, run.dir.operation, {
      mark: run.cursor.baselineMark,
      ...(token ? { continuation: token } : {}),
    });
  } catch (err) {
    const refused =
      err instanceof MydataInboundError &&
      (err.code === "bad_request" || err.code === "aade_error");
    if (!token || !refused || loop.restarted) throw err;
    loop.restarted = true;
    run.cursor = dropContinuation(run.cursor);
    loop.seen.clear();
    return null;
  }
}

/** The credentials of the run are still the ones its cursor belongs to. */
function sameAccount(config: MyDataConfig, cursor: MydataCursor): boolean {
  return (
    config.environment === cursor.environment &&
    accountKeyFor(config.aadeUserId, config.environment) === cursor.accountKey
  );
}

/** Code stored as the run's error: the error code, never a message. */
function errorCodeOf(err: unknown): string {
  return err instanceof MydataInboundError ? err.code : "sync_failed";
}

/**
 * Books what was still waiting, after the pages: a correction or cancellation
 * among them counts first. False when another run moved the cursor.
 */
async function bookWaiting(run: RunState): Promise<boolean> {
  const { orgId, dir, ctx, cursor } = run;
  if (ctx.dryRun) return true;
  const next = await completeUnfinished(
    ctx.records,
    orgId,
    cursor,
    ctx.counts,
    dir.direction,
    undefined,
    ctx.tried,
  );
  if (next === cursor) return true;
  return inOrg({ orgId }, (tx) =>
    saveCursor(
      tx,
      orgId,
      dir.connector,
      { ...next, rev: cursor.rev + 1 },
      run.expectedRev,
    ),
  );
}

/** The pages, then the waiting records, unless a follow-up run is still to read. */
async function pagesThenWaiting(run: RunState): Promise<MydataSyncResult> {
  let result: MydataSyncResult;
  try {
    result = await runPages(run);
  } catch (err) {
    // The waiting records are booked all the same; the run keeps the page's error.
    await bookWaiting(run).catch((e: unknown) =>
      log.warn("waiting records not booked", {
        orgId: run.orgId,
        code: errorCodeOf(e),
      }),
    );
    throw err;
  }
  const ended =
    result.status === "partial" ||
    (result.status === "completed" && !result.more);
  if (ended && !(await bookWaiting(run))) {
    return { status: "superseded", more: false };
  }
  return result;
}

/** Fetches and stores pages until the chain ends or the page cap is reached. */
async function runPages(run: RunState): Promise<MydataSyncResult> {
  const loop: PageLoop = { seen: new Set(), restarted: false };
  let pages = 0;

  while (pages < REQUEST_LIMITS.defaultMaxPages) {
    const config = await configOrNull(run.orgId);
    if (!config) return { status: "credentials_removed", more: false };
    // The credentials were replaced while this run was going.
    if (!sameAccount(config, run.cursor)) {
      return { status: "superseded", more: false };
    }

    const page = await fetchPage(run, config, loop);
    if (!page) continue;
    pages++;
    if (page.continuation && loop.seen.has(tokenKey(page.continuation))) {
      throw new MydataInboundError("pagination_loop");
    }

    const outcome = await processPage(run.ctx, page, run.cursor);
    const next = nextCursorAfterPage(outcome.cursor, {
      continuation: page.continuation,
      marks: outcome.marks,
      partial: outcome.partial,
      nowMs: Date.now(),
    });
    const saved = await inOrg({ orgId: run.orgId }, (tx) =>
      saveCursor(
        tx,
        run.orgId,
        run.dir.connector,
        next.cursor,
        run.expectedRev,
      ),
    );
    // Another run moved the cursor: write nothing more.
    if (!saved) return { status: "superseded", more: false };
    run.cursor = next.cursor;
    run.expectedRev = next.cursor.rev;
    if (next.chainEnded) {
      return {
        status: next.partialChain ? "partial" : "completed",
        more: false,
      };
    }
  }
  return { status: "completed", more: true };
}

async function runDirection(
  orgId: string,
  dir: Direction,
  {
    trigger,
    records,
  }: { trigger: IntegrationSyncTrigger; records: SourceRecords },
): Promise<MydataSyncResult> {
  const scope = { orgId };
  const state = await inOrg(scope, (tx) =>
    readSyncState(tx, orgId, dir.connector),
  );
  if (isAuthBlocked(state, trigger, new Date())) {
    return { status: "auth_blocked", more: false };
  }
  const config = await configOrNull(orgId);
  if (!config) return { status: "credentials_removed", more: false };

  const { cursor: stored } = cursorForIdentity(state?.rawCursor, {
    startDate: state?.cursor?.startDate ?? (await defaultStartDate(orgId)),
    environment: config.environment,
    accountKey: accountKeyFor(config.aadeUserId, config.environment),
  });

  const counts: SyncCounts = emptyCounts();
  const dryRun = config.environment === "sandbox" && !sandboxWritesEnabled();
  // Sync now retries given-up records.
  const cursor = trigger === "manual" ? restartFromGivenUp(stored) : stored;
  // A resumed chain adds to its stored counts, else the last run would hide a
  // record an earlier run set aside.
  const earlierInChain = usableContinuation(cursor, Date.now())
    ? await inOrg(scope, (tx) => readLastCounts(tx, orgId, dir.connector))
    : null;
  await inOrg(scope, (tx) => markRunStarted(tx, orgId, dir.connector));
  const chainCounts = () =>
    earlierInChain ? mergeCounts(earlierInChain, counts) : counts;
  const ctx: RecordContext = {
    orgId,
    direction: dir.direction,
    startDate: cursor.startDate,
    dryRun,
    counts,
    records,
    tried: new Set(),
  };

  try {
    let result = await pagesThenWaiting({
      orgId,
      dir,
      ctx,
      cursor,
      expectedRev: state?.rev ?? null,
    });
    // Records that could not be read are not a clean run.
    if (result.status === "completed" && counts.rejectedTotal > 0) {
      result = { ...result, status: "partial" };
    }
    if (result.status === "completed" || result.status === "partial") {
      await inOrg(scope, (tx) =>
        finishRun(tx, orgId, dir.connector, chainCounts(), null),
      );
    }
    return result;
  } catch (err) {
    // Keep what this run did visible; the cursor stays where it was saved.
    await inOrg(scope, (tx) =>
      finishRun(tx, orgId, dir.connector, chainCounts(), errorCodeOf(err)),
    ).catch(() => undefined);
    throw err;
  }
}

/**
 * AADE errors are thrown as `MydataInboundError`, which keeps nothing of the
 * response body.
 */
export async function runMydataSync(
  orgId: string,
  opts: { trigger: IntegrationSyncTrigger; records: SourceRecords },
): Promise<MydataSyncResult> {
  let result: MydataSyncResult = { status: "completed", more: false };
  let more = false;
  let partial = false;
  for (const dir of DIRECTIONS) {
    result = await runDirection(orgId, dir, opts);
    // Either chain stopped at its page cap: a follow-up run is needed.
    more = more || result.more;
    partial = partial || result.status === "partial";
    if (result.status !== "completed" && result.status !== "partial") break;
  }
  await linkWaitingCredits(orgId, opts.records);
  // A gap in the first chain is not hidden by a clean second one.
  const status =
    partial && result.status === "completed" ? "partial" : result.status;
  result = { status, more };
  log.info("mydata sync run", {
    orgId,
    trigger: opts.trigger,
    status: result.status,
    more: result.more,
  });
  return result;
}
