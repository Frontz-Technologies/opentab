import "server-only";
import type { Readable } from "node:stream";
import type { ImapFlow } from "imapflow";
import { createLogger } from "@/lib/logging";
import type { MailboxAccount } from "@opentab/db/schema";
import { connectionFromRow, getAccountRow, sameMailbox } from "./account";
import { withMailboxClient } from "./connect";
import {
  decideCursor,
  parseCursor,
  type CursorDecision,
  type MailboxCursor,
} from "./cursor";
import { mapImapError, OwnSideFault, refusedFileName, StopRun } from "./errors";
import { limitStructure } from "./structure";
import { readSyncState, swapCursor, writeSyncState } from "./sync-state";
import { emptyCounts, mergeCounts, type RunCounts } from "./tally";
import type { MailboxMessage, PollOptions, PollOutcome } from "./types";

const log = createLogger("mailbox");

const DEFAULTS = {
  maxMessagesPerRun: 200,
  connectTimeoutMs: 15_000,
  socketTimeoutMs: 60_000,
  totalTimeoutMs: 10 * 60_000,
};
/** A message whose handler fails this many runs in a row is skipped. */
const MAX_FAILED_RUNS = 3;
const PART_ID = /^[0-9]+(\.[0-9]+)*$/;

type OnMessage = (message: MailboxMessage) => Promise<void>;

interface RunContext {
  orgId: string;
  /** The account as the run found it, to tell whether a save changed it. */
  account: MailboxAccount;
  accountId: string;
  folder: string;
  maxAgeDays: number;
  maxMessagesPerRun: number;
  onMessage: OnMessage;
  stored: MailboxCursor | null;
  /** The cursor JSON this run last saw in the database, for `swapCursor`. */
  saved: unknown;
  shouldStop?: PollOptions["shouldStop"];
  onSkipped?: PollOptions["onSkipped"];
  /** Counts of this run's own doing (given-up messages). */
  counts: RunCounts;
  /** The caller's tally: its saved skipped files are dropped on a reset. */
  tally?: Partial<RunCounts>;
  guard: StreamGuard;
}

/** Raised when another run or a reset moved the cursor under this run. */
class ConcurrentRunError extends Error {}

/**
 * The connection serves one download at a time: an unread stream blocks the
 * next command. At most one stream is open; a new download, or the end of a
 * message, destroys the old one.
 */
class StreamGuard {
  private open: Readable | null = null;
  track(stream: Readable): Readable {
    this.release();
    this.open = stream;
    return stream;
  }
  release(): void {
    this.open?.destroy();
    this.open = null;
  }
}

/** Saves the cursor, or throws when it is no longer ours to move. */
async function saveCursor(
  ctx: RunContext,
  cursor: MailboxCursor,
): Promise<void> {
  const ok = await swapCursor(ctx.orgId, ctx.accountId, ctx.saved, cursor);
  if (!ok) throw new ConcurrentRunError();
  ctx.saved = cursor;
}

function advance(cursor: MailboxCursor, uid: number): MailboxCursor {
  return {
    folder: cursor.folder,
    uidValidity: cursor.uidValidity,
    lastUid: uid,
    ...(cursor.backlog ? { backlog: cursor.backlog } : {}),
  };
}

interface Candidates {
  uids: number[];
  /** More matching mail is left for a later run. */
  truncated: boolean;
}

/**
 * Step 1: ask the server which UIDs are new, oldest first, cut to the cap.
 * While the first read's backlog is open, the search stays inside it: UIDs
 * above `upTo` that are older than the window cannot appear, and none of the
 * backlog's own UIDs below it lose the date filter.
 */
async function findCandidates(
  client: ImapFlow,
  decision: CursorDecision,
  lastUid: number,
  max: number,
  backlog: { upTo: number; since: Date } | null,
): Promise<Candidates> {
  if (decision.mode === "idle") return { uids: [], truncated: false };
  let query: Record<string, unknown>;
  if (backlog) {
    if (backlog.upTo <= lastUid) return { uids: [], truncated: false };
    query = {
      uid: `${lastUid + 1}:${backlog.upTo}`,
      since: backlog.since,
    };
  } else if (decision.mode === "first_run") {
    query = { since: decision.since };
  } else {
    query = { uid: `${decision.fromUid}:*` };
  }
  const found = await client.search(query, { uid: true });
  // A refused SEARCH resolves to false. Treating it as "no mail" would move
  // the cursor past mail we never saw, so it is an error.
  if (!Array.isArray(found)) throw new Error("search failed");
  // `N:*` always includes the last message, even when its UID is below N.
  const all = [...new Set(found)]
    .filter((uid) => uid > lastUid && (!backlog || uid <= backlog.upTo))
    .sort((a, b) => a - b);
  return { uids: all.slice(0, max), truncated: all.length > max };
}

/**
 * Step 2: read the metadata of just those UIDs. The loop finishes before any
 * other command runs, because imapflow forbids commands inside a fetch loop.
 */
async function fetchMessages(
  client: ImapFlow,
  uids: number[],
  guard: StreamGuard,
): Promise<MailboxMessage[]> {
  if (uids.length === 0) return [];
  const wanted = new Set(uids);
  const byUid = new Map<number, MailboxMessage>();
  const query = {
    uid: true,
    envelope: true,
    bodyStructure: true,
    internalDate: true,
  };
  for await (const m of client.fetch(uids.join(","), query, { uid: true })) {
    if (!wanted.has(m.uid)) continue;
    const when = m.internalDate ?? m.envelope?.date;
    const date = when ? new Date(when) : null;
    byUid.set(m.uid, {
      uid: m.uid,
      messageId: m.envelope?.messageId?.slice(0, 998) ?? null,
      date: date && !Number.isNaN(date.getTime()) ? date : null,
      bodyStructure: limitStructure(m.bodyStructure),
      download: async (partId, { maxBytes }) => {
        if (!PART_ID.test(partId)) return null;
        // 0 or NaN could mean "no limit" to the library.
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
          throw new Error("maxBytes must be a positive integer");
        }
        // The last stream must be finished before the next download starts.
        guard.release();
        const res = await client.download(String(m.uid), partId, {
          uid: true,
          maxBytes,
        });
        if (!res.content) {
          // imapflow answers `{}` both for a part the server does not have
          // and for a connection that has dropped (no mailbox any more). The
          // second is not a bad file: the mail must be tried again.
          if (client.usable === false || !client.mailbox) {
            throw Object.assign(new Error("connection lost"), {
              code: "NoConnection",
            });
          }
          return null;
        }
        // A stream that errors with no listener would crash the process. The
        // caller still sees the error through its own pipeline.
        res.content.on("error", () => {});
        return guard.track(res.content);
      },
    });
  }
  return uids.flatMap((uid) => byUid.get(uid) ?? []);
}

interface HandleResult {
  cursor: MailboxCursor;
  processed: number;
  skipped: number;
  failed: boolean;
  /** The failure was a dropped connection. */
  lost?: boolean;
  stopped: boolean;
}

/** Records a message given up for good, and tells the caller before moving on. */
async function giveUp(
  ctx: RunContext,
  message: MailboxMessage,
  name: string,
): Promise<void> {
  await ctx.onSkipped?.({ uid: message.uid, date: message.date, name });
  const item = {
    reason: "handler_failed",
    name,
    date: message.date ? message.date.toISOString().slice(0, 10) : null,
    uid: message.uid,
  };
  ctx.counts = mergeCounts(ctx.counts, {
    skipped: 1,
    skippedByReason: { handler_failed: 1 },
    // Listed as given up only, not also among the skipped files.
    givenUp: [item],
  });
}

/**
 * Step 3: hand the messages over in UID order. The cursor moves only after a
 * handler succeeds. A handler that fails keeps its UID for the next run; after
 * three runs in a row it is skipped so one bad message cannot block the rest.
 * A skip is announced through `onSkipped` first: if that fails, the message
 * stays and is tried again, so a skip is never silent.
 */
async function handleMessages(
  ctx: RunContext,
  messages: MailboxMessage[],
  start: MailboxCursor,
): Promise<HandleResult> {
  let cursor = start;
  let processed = 0;
  let skipped = 0;
  for (const message of messages) {
    if (await ctx.shouldStop?.()) {
      return { cursor, processed, skipped, failed: false, stopped: true };
    }
    let failure = false;
    let stopRun = false;
    let lost = false;
    let ownSide = false;
    let fileName = "";
    try {
      await ctx.onMessage(message);
    } catch (err) {
      if (err instanceof StopRun) stopRun = true;
      else {
        failure = true;
        ownSide = err instanceof OwnSideFault;
        fileName = refusedFileName(err);
        // A dropped connection is counted against the mail like any failure
        // (a mail that always kills the connection is still given up), but
        // the run reports it as a connection error.
        lost = mapImapError(err) === "connect_failed";
      }
    } finally {
      ctx.guard.release();
    }
    // Not a failure: the mail keeps its place and no try is counted against it.
    if (stopRun) {
      return { cursor, processed, skipped, failed: false, stopped: true };
    }
    if (!failure) {
      cursor = advance(cursor, message.uid);
      processed++;
      ctx.counts.processed = processed;
      await saveCursor(ctx, cursor);
      continue;
    }
    // Our own side is down: the mail is not at fault, so no try is counted.
    if (ownSide) {
      return { cursor, processed, skipped, failed: true, stopped: false };
    }
    const runs =
      cursor.failedUid === message.uid ? (cursor.failCount ?? 0) + 1 : 1;
    if (runs >= MAX_FAILED_RUNS) {
      try {
        await giveUp(ctx, message, fileName);
        const next = advance(cursor, message.uid);
        await saveCursor(ctx, next);
        cursor = next;
        skipped++;
        continue;
      } catch (err) {
        if (err instanceof ConcurrentRunError) throw err;
      }
    }
    cursor = { ...cursor, failedUid: message.uid, failCount: runs };
    await saveCursor(ctx, cursor);
    return { cursor, processed, skipped, failed: true, lost, stopped: false };
  }
  return { cursor, processed, skipped, failed: false, stopped: false };
}

interface Backlog {
  upTo: number;
  since: Date;
}

/**
 * The first read of a folder is a backlog: the window's date filter is pinned
 * to the UIDs that existed then, so it holds across pages, retries and later
 * polls. Mail that arrives afterwards is read without it.
 */
function backlogOf(
  decision: CursorDecision,
  stored: MailboxCursor | null,
  uidNext: number | undefined,
): Backlog | null {
  if (decision.mode === "first_run" && typeof uidNext === "number") {
    return { upTo: Math.max(0, uidNext - 1), since: decision.since };
  }
  return stored?.backlog
    ? { upTo: stored.backlog.upTo, since: new Date(stored.backlog.since) }
    : null;
}

/**
 * Where a first run starts. Without a UID high-water mark from the server it
 * anchors just below the oldest mail in the window instead.
 */
function firstCursor(
  fresh: MailboxCursor,
  backlog: Backlog | null,
  uids: number[],
): MailboxCursor {
  if (!backlog) return { ...fresh, lastUid: uids.length > 0 ? uids[0] - 1 : 0 };
  return {
    ...fresh,
    backlog: { upTo: backlog.upTo, since: backlog.since.toISOString() },
  };
}

async function runInFolder(
  client: ImapFlow,
  ctx: RunContext,
): Promise<PollOutcome & { reset?: boolean }> {
  const lock = await client.getMailboxLock(ctx.folder, { readOnly: true });
  try {
    const mailbox = client.mailbox;
    if (!mailbox) throw new Error("no mailbox selected");
    const decision = decideCursor(
      ctx.stored,
      { uidValidity: mailbox.uidValidity, uidNext: mailbox.uidNext },
      ctx.folder,
      new Date(),
      ctx.maxAgeDays,
    );
    const fresh: MailboxCursor = {
      folder: ctx.folder,
      uidValidity: mailbox.uidValidity.toString(),
      lastUid: 0,
    };
    const firstRun = decision.mode === "first_run";
    const stored = firstRun ? null : ctx.stored;
    const backlog = backlogOf(decision, stored, mailbox.uidNext);
    const { uids, truncated } = await findCandidates(
      client,
      decision,
      stored?.lastUid ?? 0,
      ctx.maxMessagesPerRun,
      backlog,
    );
    const start = firstRun
      ? firstCursor(fresh, backlog, uids)
      : (ctx.stored ?? fresh);
    const messages = await fetchMessages(client, uids, ctx.guard);
    const reset = decision.mode === "first_run" && decision.reset;
    // The files skipped before are read again: they are not listed twice.
    if (reset && ctx.tally) ctx.tally.recentSkipped = [];
    try {
      const result = await handleMessages(ctx, messages, start);
      let cursor = result.cursor;
      if (backlog && !result.failed && !result.stopped && !truncated) {
        // The whole backlog has been seen: later mail has no date filter.
        cursor = { ...fresh, lastUid: backlog.upTo };
        await saveCursor(ctx, cursor);
      }
      if (result.failed) {
        return {
          kind: "error",
          code: result.lost ? "connect_failed" : "handler_failed",
          reset,
        };
      }
      return {
        kind: "ok",
        processed: result.processed,
        skipped: result.skipped,
        lastUid: cursor.lastUid,
        stopped: result.stopped,
        reset,
      };
    } catch (err) {
      if (err instanceof ConcurrentRunError) {
        return { kind: "error", code: "concurrent_run" };
      }
      throw err;
    }
  } finally {
    ctx.guard.release();
    lock.release();
  }
}

/**
 * Reads new messages of the org's mailbox read-only and calls `onMessage` once
 * per message, in UID order. One connection, one folder, at most
 * `maxMessagesPerRun` messages; the rest wait for the next run. Safe to run
 * again after a stop half-way: the cursor is saved after each handled UID.
 */
export async function pollMailbox(
  orgId: string,
  onMessage: OnMessage,
  opts: PollOptions = {},
): Promise<PollOutcome> {
  const row = await getAccountRow(orgId);
  if (!row || !row.enabled) return { kind: "error", code: "not_configured" };

  const settings = {
    maxMessagesPerRun: opts.maxMessagesPerRun ?? DEFAULTS.maxMessagesPerRun,
    connectTimeoutMs: opts.connectTimeoutMs ?? DEFAULTS.connectTimeoutMs,
    socketTimeoutMs: opts.socketTimeoutMs ?? DEFAULTS.socketTimeoutMs,
    totalTimeoutMs: opts.totalTimeoutMs ?? DEFAULTS.totalTimeoutMs,
  };
  const state = await readSyncState(orgId, row.id);
  const ctx: RunContext = {
    orgId,
    account: row,
    accountId: row.id,
    folder: row.folder,
    maxAgeDays: row.maxAgeDays,
    maxMessagesPerRun: settings.maxMessagesPerRun,
    onMessage,
    stored: parseCursor(state?.cursorJson),
    saved: state?.cursorJson ?? null,
    shouldStop: opts.shouldStop,
    onSkipped: opts.onSkipped,
    counts: emptyCounts(),
    tally: opts.tally,
    guard: new StreamGuard(),
  };
  await writeSyncState(orgId, row.id, { lastStartedAt: new Date() });

  let outcome: PollOutcome & { reset?: boolean };
  try {
    const run = await withMailboxClient(
      connectionFromRow(row),
      settings,
      (client) => runInFolder(client, ctx),
    );
    outcome = run.kind === "ok" ? run.value : run;
  } catch (err) {
    // Decrypting the stored password failed.
    outcome = { kind: "error", code: mapImapError(err) };
  }

  await recordOutcome(ctx, outcome, opts.tally);
  return outcome.kind === "ok"
    ? {
        kind: "ok",
        processed: outcome.processed,
        skipped: outcome.skipped,
        lastUid: outcome.lastUid,
        ...(outcome.stopped ? { stopped: true } : {}),
      }
    : { kind: "error", code: outcome.code };
}

async function accountChanged(ctx: RunContext): Promise<boolean> {
  const current = await getAccountRow(ctx.orgId);
  return !current || !sameMailbox(current, ctx.account);
}

async function recordOutcome(
  ctx: RunContext,
  outcome: PollOutcome & { reset?: boolean },
  tally: Partial<RunCounts> = {},
): Promise<void> {
  // A save that changed the login or folder while this run went: the saved
  // state, if any, belongs to the new settings. The run writes nothing about
  // the old ones, whether it stopped or failed.
  if (
    (outcome.kind === "error" || outcome.stopped) &&
    (await accountChanged(ctx))
  ) {
    return;
  }
  if (outcome.kind === "error") {
    log.warn("mailbox poll failed", { code: outcome.code });
    // A run that lost the cursor leaves the status to the run that won it.
    if (outcome.code === "concurrent_run") return;
    await writeSyncState(ctx.orgId, ctx.accountId, {
      lastError: outcome.code,
      lastCountsJson: mergeCounts(tally, ctx.counts),
    });
    return;
  }
  log.info("mailbox poll done", {
    processed: outcome.processed,
    skipped: outcome.skipped,
    reset: outcome.reset === true,
    stopped: outcome.stopped === true,
  });
  await writeSyncState(ctx.orgId, ctx.accountId, {
    lastSuccessAt: new Date(),
    lastError: null,
    // After a renumbering the old UIDs mean other mails: drop them.
    lastCountsJson: mergeCounts(
      outcome.reset ? { ...tally, givenUp: undefined } : tally,
      { ...ctx.counts, reset: outcome.reset === true },
    ),
  });
}

/**
 * Clears the saved cursor, so the next run reads the whole `max_age_days`
 * window again. Safe: mail already imported is recognised and skipped. This is
 * how a message that was given up after repeated failures gets another try.
 * A run in progress notices and stops. Returns false when there is no mailbox.
 */
export async function resetMailboxCursor(orgId: string): Promise<boolean> {
  const row = await getAccountRow(orgId);
  if (!row) return false;
  // The mails given up are read again, so they leave the list.
  const { givenUp: gone, ...kept } = ((await readSyncState(orgId, row.id))
    ?.lastCountsJson ?? {}) as Partial<RunCounts>;
  // Files skipped earlier come up again when the folder is read again.
  const counts = { ...kept, recentSkipped: [] };
  await writeSyncState(orgId, row.id, {
    cursorJson: null,
    ...(gone || kept.recentSkipped?.length ? { lastCountsJson: counts } : {}),
  });
  return true;
}
