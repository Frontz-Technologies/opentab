// The inbound myDATA sync for one organisation. Per page: fetch (no database),
// process every record (each step is idempotent), then save the cursor in one
// revision-checked write. A crash before the save refetches the page and finds
// every record already stored; a crash after it moves on. Either way each
// MARK ends up once. Nothing here submits, cancels or issues anything: the
// requests are GET reads of the two RequestDocs operations.

import { createLogger } from "@/lib/logging";
import type { MyDataConfig } from "../types";
import { emptyCounts, type SyncCounts } from "./counts";
import {
  accountKeyFor,
  clearAttempts,
  cursorForIdentity,
  dropContinuation,
  usableContinuation,
  type MydataCursor,
} from "./cursor";
import { nextCursorAfterPage } from "./cursor-advance";
import { loadMydataConfig } from "./credentials";
import { MydataInboundError } from "./errors";
import { processPage } from "./page-processor";
import type { RecordContext } from "./record-dispatch";
import { completeUnfinished } from "./repair";
import { REQUEST_LIMITS, requestPage } from "./request-docs";
import {
  finishRun,
  isAuthBlocked,
  markRunStarted,
  MYDATA_CONNECTOR,
  readSyncState,
  saveCursor,
  type MydataConnector,
} from "./sync-state";
import type { MydataReadOperation } from "./request-query";

export { setStartDate } from "./start-date";

const log = createLogger("mydata-sync");

/** Why a run started; the same values as the job payload. */
export type MydataSyncTrigger = "schedule" | "manual" | "continue";

export type MydataSyncStatus =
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

// Issued invoices are read in a later change; only received documents are
// pulled for now.
const DIRECTIONS: Direction[] = [
  {
    direction: "received",
    connector: MYDATA_CONNECTOR.received,
    operation: "RequestDocs",
  },
];

/** Sandbox runs only read and count, unless an operator turns writes on. */
function sandboxWritesEnabled(): boolean {
  const v = process.env.MYDATA_SANDBOX_WRITE;
  return v === "1" || v === "true";
}

const defaultStartDate = (now: Date) => `${now.getUTCFullYear()}-01-01`;

async function configOrNull(orgId: string): Promise<MyDataConfig | null> {
  try {
    return await loadMydataConfig(orgId);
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

/**
 * Fetches and stores pages until the chain ends or the page cap is reached.
 * The saved token is dropped once per run when AADE refuses it, and the chain
 * restarts from the same baseline.
 */
async function runPages(run: RunState): Promise<MydataSyncResult> {
  const { orgId, dir, ctx } = run;
  const seen = new Set<string>();
  let restarted = false;
  let pages = 0;
  let partialChain = false;

  while (pages < REQUEST_LIMITS.defaultMaxPages) {
    const config = await configOrNull(orgId);
    if (!config) return { status: "credentials_removed", more: false };
    if (
      config.environment !== run.cursor.environment ||
      accountKeyFor(config.aadeUserId, config.environment) !==
        run.cursor.accountKey
    ) {
      // The credentials were replaced while this run was going.
      return { status: "superseded", more: false };
    }

    const token = usableContinuation(run.cursor, Date.now());
    if (run.cursor.continuation && !token) {
      run.cursor = dropContinuation(run.cursor);
    }
    if (token)
      seen.add(JSON.stringify([token.nextPartitionKey, token.nextRowKey]));

    let page;
    try {
      page = await requestPage(config, dir.operation, {
        mark: run.cursor.baselineMark,
        ...(token ? { continuation: token } : {}),
      });
    } catch (err) {
      const refused =
        err instanceof MydataInboundError &&
        (err.code === "bad_request" || err.code === "aade_error");
      if (token && refused && !restarted) {
        restarted = true;
        run.cursor = dropContinuation(run.cursor);
        seen.clear();
        continue;
      }
      throw err;
    }
    pages++;

    if (page.continuation) {
      const key = JSON.stringify([
        page.continuation.nextPartitionKey,
        page.continuation.nextRowKey,
      ]);
      if (seen.has(key)) throw new MydataInboundError("pagination_loop");
    }

    const outcome = await processPage(ctx, page, run.cursor);
    const next = nextCursorAfterPage(outcome.cursor, {
      continuation: page.continuation,
      marks: outcome.marks,
      partial: outcome.partial,
      nowMs: Date.now(),
    });
    const saved = await saveCursor(
      orgId,
      dir.connector,
      next.cursor,
      run.expectedRev,
    );
    // Another run moved the cursor: write nothing more.
    if (!saved) return { status: "superseded", more: false };
    run.cursor = next.cursor;
    run.expectedRev = next.cursor.rev;
    if (next.chainEnded) {
      partialChain = next.partialChain;
      break;
    }
    if (pages >= REQUEST_LIMITS.defaultMaxPages) {
      return { status: "completed", more: true };
    }
  }
  return { status: partialChain ? "partial" : "completed", more: false };
}

/** Code stored as the run's error: the error code, never a message. */
function errorCodeOf(err: unknown): string {
  return err instanceof MydataInboundError ? err.code : "sync_failed";
}

async function runDirection(
  orgId: string,
  dir: Direction,
  trigger: MydataSyncTrigger,
): Promise<MydataSyncResult> {
  const state = await readSyncState(orgId, dir.connector);
  if (isAuthBlocked(state, trigger, new Date())) {
    return { status: "auth_blocked", more: false };
  }
  const config = await configOrNull(orgId);
  if (!config) return { status: "credentials_removed", more: false };

  const { cursor: stored } = cursorForIdentity(state?.rawCursor, {
    startDate: state?.cursor?.startDate ?? defaultStartDate(new Date()),
    environment: config.environment,
    accountKey: accountKeyFor(config.aadeUserId, config.environment),
  });
  await markRunStarted(orgId, dir.connector);

  const counts: SyncCounts = emptyCounts();
  const dryRun = config.environment === "sandbox" && !sandboxWritesEnabled();
  // Sync now gives every record that gave up a fresh set of attempts.
  let cursor = trigger === "manual" ? clearAttempts(stored) : stored;
  const ctx: RecordContext = {
    orgId,
    direction: dir.direction,
    startDate: cursor.startDate,
    dryRun,
    counts,
  };

  try {
    if (!dryRun) cursor = await completeUnfinished(orgId, cursor, counts);
    const result = await runPages({
      orgId,
      dir,
      ctx,
      cursor,
      expectedRev: state?.rev ?? null,
    });
    if (result.status === "completed" || result.status === "partial") {
      await finishRun(orgId, dir.connector, counts, null);
    }
    return result;
  } catch (err) {
    // Keep what this run did visible; the cursor stays where it was saved.
    await finishRun(orgId, dir.connector, counts, errorCodeOf(err)).catch(
      () => undefined,
    );
    throw err;
  }
}

/**
 * Runs the inbound sync for one organisation. Everything is scoped to the
 * organisation and its own active credentials. Errors from AADE are thrown as
 * `MydataInboundError` for the job to classify; nothing from a response body
 * is kept.
 */
export async function runMydataSync(
  orgId: string,
  opts: { trigger: MydataSyncTrigger },
): Promise<MydataSyncResult> {
  let result: MydataSyncResult = { status: "completed", more: false };
  for (const dir of DIRECTIONS) {
    result = await runDirection(orgId, dir, opts.trigger);
    if (result.status !== "completed" && result.status !== "partial") break;
  }
  log.info("mydata sync run", {
    orgId,
    trigger: opts.trigger,
    status: result.status,
    more: result.more,
  });
  return result;
}
