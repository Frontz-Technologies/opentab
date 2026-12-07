import "server-only";
import type { ImapFlow } from "imapflow";
import { createLogger } from "@/lib/logging";
import { connectionFromRow, getAccountRow } from "./account";
import { withMailboxClient } from "./connect";
import {
  decideCursor,
  parseCursor,
  type CursorDecision,
  type MailboxCursor,
} from "./cursor";
import { mapImapError } from "./errors";
import { limitStructure } from "./structure";
import { readSyncState, writeSyncState } from "./sync-state";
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
  accountId: string;
  folder: string;
  maxAgeDays: number;
  maxMessagesPerRun: number;
  onMessage: OnMessage;
  stored: MailboxCursor | null;
}

function advance(cursor: MailboxCursor, uid: number): MailboxCursor {
  return {
    folder: cursor.folder,
    uidValidity: cursor.uidValidity,
    lastUid: uid,
  };
}

/** Step 1: ask the server which UIDs are new, oldest first, cut to the cap. */
async function findCandidates(
  client: ImapFlow,
  decision: CursorDecision,
  lastUid: number,
  max: number,
): Promise<number[]> {
  if (decision.mode === "idle") return [];
  const found =
    decision.mode === "first_run"
      ? await client.search({ since: decision.since }, { uid: true })
      : await client.search({ uid: `${decision.fromUid}:*` }, { uid: true });
  // A refused SEARCH resolves to false. Treating it as "no mail" would move
  // the cursor past mail we never saw, so it is an error.
  if (!Array.isArray(found)) throw new Error("search failed");
  const uids = found;
  // `N:*` always includes the last message, even when its UID is below N.
  return [...new Set(uids)]
    .filter((uid) => uid > lastUid)
    .sort((a, b) => a - b)
    .slice(0, max);
}

/**
 * Step 2: read the metadata of just those UIDs. The loop finishes before any
 * other command runs, because imapflow forbids commands inside a fetch loop.
 */
async function fetchMessages(
  client: ImapFlow,
  uids: number[],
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
        const res = await client.download(String(m.uid), partId, {
          uid: true,
          maxBytes,
        });
        // A stream that errors with no listener would crash the process. The
        // caller still sees the error through its own pipeline.
        res.content?.on("error", () => {});
        return res.content ?? null;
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
}

/**
 * Step 3: hand the messages over in UID order. The cursor moves only after a
 * handler succeeds. A handler that fails keeps its UID for the next run; after
 * three runs in a row it is skipped so one bad message cannot block the rest.
 */
async function handleMessages(
  ctx: RunContext,
  messages: MailboxMessage[],
  start: MailboxCursor,
): Promise<HandleResult> {
  let cursor = start;
  let processed = 0;
  let skipped = 0;
  const save = () =>
    writeSyncState(ctx.orgId, ctx.accountId, { cursorJson: cursor });
  for (const message of messages) {
    try {
      await ctx.onMessage(message);
      cursor = advance(cursor, message.uid);
      processed++;
      await save();
    } catch {
      const runs =
        cursor.failedUid === message.uid ? (cursor.failCount ?? 0) + 1 : 1;
      if (runs >= MAX_FAILED_RUNS) {
        cursor = advance(cursor, message.uid);
        skipped++;
        await save();
        continue;
      }
      cursor = { ...cursor, failedUid: message.uid, failCount: runs };
      await save();
      return { cursor, processed, skipped, failed: true };
    }
  }
  return { cursor, processed, skipped, failed: false };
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
    const uids = await findCandidates(
      client,
      decision,
      firstRun ? 0 : (ctx.stored?.lastUid ?? 0),
      ctx.maxMessagesPerRun,
    );
    // A first run anchors the age window: the cursor starts just below the
    // oldest message in it (or at the end of the folder when it is empty), so
    // a later run, even after a failed handler, never reads older mail.
    const anchor =
      uids.length > 0 ? uids[0] - 1 : Math.max(0, (mailbox.uidNext ?? 1) - 1);
    const start = firstRun
      ? { ...fresh, lastUid: anchor }
      : (ctx.stored ?? fresh);
    const messages = await fetchMessages(client, uids);
    const result = await handleMessages(ctx, messages, start);
    const { cursor } = result;
    if (firstRun && uids.length === 0 && typeof mailbox.uidNext === "number") {
      await writeSyncState(ctx.orgId, ctx.accountId, { cursorJson: cursor });
    }
    const reset = decision.mode === "first_run" && decision.reset;
    if (result.failed) return { kind: "error", code: "handler_failed", reset };
    return {
      kind: "ok",
      processed: result.processed,
      skipped: result.skipped,
      lastUid: cursor.lastUid,
      reset,
    };
  } finally {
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
    accountId: row.id,
    folder: row.folder,
    maxAgeDays: row.maxAgeDays,
    maxMessagesPerRun: settings.maxMessagesPerRun,
    onMessage,
    stored: parseCursor(state?.cursorJson),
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

  await recordOutcome(ctx, outcome);
  return outcome.kind === "ok"
    ? {
        kind: "ok",
        processed: outcome.processed,
        skipped: outcome.skipped,
        lastUid: outcome.lastUid,
      }
    : { kind: "error", code: outcome.code };
}

async function recordOutcome(
  ctx: RunContext,
  outcome: PollOutcome & { reset?: boolean },
): Promise<void> {
  if (outcome.kind === "error") {
    log.warn("mailbox poll failed", { code: outcome.code });
    await writeSyncState(ctx.orgId, ctx.accountId, {
      lastError: outcome.code,
    });
    return;
  }
  log.info("mailbox poll done", {
    processed: outcome.processed,
    skipped: outcome.skipped,
    reset: outcome.reset === true,
  });
  await writeSyncState(ctx.orgId, ctx.accountId, {
    lastSuccessAt: new Date(),
    lastError: null,
    lastCountsJson: {
      processed: outcome.processed,
      skipped: outcome.skipped,
      reset: outcome.reset === true,
    },
  });
}
