import "server-only";
import { UnrecoverableError } from "bullmq";
import { z } from "zod";
import {
  claimUnsettledSources,
  countSourceFilesSince,
  listWaitingSources,
  releaseUnsettledTries,
  companyToday,
} from "@/lib/inbox";
import { getAiSettings, getAiSettingsSecret, isFeatureEnabled } from "@/lib/ai";
import { enqueueSourceRead } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { getAccountRow, isMailboxEnabled, sameMailbox } from "./account";
import type { FileScope } from "@/lib/files";
import { createMessageHandler, handlerDeps } from "./handle-message";
import {
  MAX_FILES_PER_DAY,
  MAX_FILES_PER_RUN,
  MAX_RECENT_SKIPPED,
} from "./limits";
import { pollMailbox } from "./poll";
import { readSyncState, writeSyncState } from "./sync-state";
import {
  emptyCounts,
  mergeCounts,
  type RunCounts,
  type SkippedItem,
} from "./tally";

const log = createLogger("job:mailbox-poll");

const payloadSchema = z.object({ orgId: z.string().uuid() });
const DAY_MS = 24 * 60 * 60 * 1000;
/** A stored file untouched this long has no read under way. */
const SWEEP_AFTER_MS = 15 * 60 * 1000;

/** The mails given up in earlier runs, read back from the saved counts. */
function storedGivenUp(counts: unknown): SkippedItem[] {
  const list = (counts as { givenUp?: unknown } | null)?.givenUp;
  if (!Array.isArray(list)) return [];
  return list
    .flatMap((i): SkippedItem[] =>
      typeof i?.uid === "number"
        ? [
            {
              reason: "handler_failed",
              name: typeof i.name === "string" ? i.name : "",
              date: typeof i.date === "string" ? i.date.slice(0, 10) : null,
              uid: i.uid,
            },
          ]
        : [],
    )
    .slice(-MAX_RECENT_SKIPPED);
}

/**
 * The files skipped in earlier runs, read back from the saved counts, so the
 * status card keeps listing them (newest last) until the folder is re-read.
 */
function storedRecentSkipped(counts: unknown): SkippedItem[] {
  const list = (counts as { recentSkipped?: unknown } | null)?.recentSkipped;
  if (!Array.isArray(list)) return [];
  return list
    .flatMap((i): SkippedItem[] =>
      typeof i?.reason === "string" && typeof i?.name === "string"
        ? [
            {
              reason: i.reason,
              name: i.name,
              date: typeof i.date === "string" ? i.date.slice(0, 10) : null,
              ...(typeof i.uid === "number" ? { uid: i.uid } : {}),
            },
          ]
        : [],
    )
    .slice(-MAX_RECENT_SKIPPED);
}

/**
 * Saves a given-up mail at once, not only at the end of the run: a run that
 * dies after the cursor passed the mail must still leave it listed.
 */
async function recordGivenUp(
  inOrg: FileScope,
  orgId: string,
  accountId: string,
  info: { uid: number; date: Date | null; name?: string },
): Promise<void> {
  await inOrg(async (db) => {
    const state = await readSyncState(orgId, accountId, db);
    const stored = state?.lastCountsJson;
    const item: SkippedItem = {
      reason: "handler_failed",
      name: info.name ?? "",
      date: info.date ? await companyToday(db, orgId, info.date) : null,
      uid: info.uid,
    };
    const lastCountsJson = mergeCounts(
      typeof stored === "object" && stored !== null ? stored : {},
      { givenUp: [item] },
    );
    await writeSyncState(orgId, accountId, { lastCountsJson }, db);
  });
}

/**
 * Queues stored files no one reads: jobs lost between storing and queueing,
 * files waiting for AI, paused mailboxes. Only while the mailbox is on.
 */
async function sweep(inOrg: FileScope, orgId: string): Promise<number> {
  const { enabled, settings } = await inOrg(async (db) => {
    const enabled = await isMailboxEnabled(orgId, db);
    return { enabled, settings: enabled && (await getAiSettings(orgId, db)) };
  });
  if (!enabled) return 0;
  // Files waiting for AI are queued only once AI could read them, so a switched
  // off organisation does not fill the read queue with no-op jobs.
  const aiReady =
    isFeatureEnabled("extraction") &&
    !(settings && (!settings.enabled || !settings.receiptExtractionEnabled)) &&
    // A key that cannot be decrypted counts as AI off.
    (await getAiSettingsSecret(orgId, "extraction").catch(() => null)) !== null;
  const before = new Date(Date.now() - SWEEP_AFTER_MS);
  const waiting = await inOrg((db) =>
    listWaitingSources(db, orgId, before, 50, { includeNoAi: aiReady }),
  );
  // Read and saved, but settling failed: a few more tries, spaced out.
  const claimed = await inOrg((db) => claimUnsettledSources(db, orgId, before));
  let queued = 0;
  const sent = new Set<string>();
  for (const id of [...waiting, ...claimed]) {
    try {
      await enqueueSourceRead(orgId, id);
      sent.add(id);
      queued++;
    } catch {
      break; // Queue trouble: the next run tries again.
    }
  }
  // A try is spent only on a file that was queued: give back the others.
  const unsent = claimed.filter((id) => !sent.has(id));
  await inOrg((db) =>
    releaseUnsettledTries(db, orgId, unsent, new Date(before.getTime() - 1)),
  );
  return queued;
}

/**
 * One poll of one organisation's mailbox: new mails go through the handler, at
 * most 20 new files per run and 100 per day; the cursor stays put so a later
 * run continues. Errors end the run quietly with the code saved.
 */
export async function processMailboxPoll(
  rawPayload: unknown,
  inOrg: FileScope,
): Promise<{ status: string }> {
  const parsed = payloadSchema.safeParse(rawPayload);
  if (!parsed.success) throw new UnrecoverableError("invalid_payload");
  const { orgId } = parsed.data;

  const row = await inOrg((db) => getAccountRow(orgId, db));
  if (!row || !row.enabled) {
    return { status: "not_configured" };
  }

  const previous = await inOrg((db) => readSyncState(orgId, row.id, db));
  const tally: Partial<RunCounts> = {
    ...emptyCounts(),
    givenUp: storedGivenUp(previous?.lastCountsJson),
    recentSkipped: storedRecentSkipped(previous?.lastCountsJson),
  };
  /**
   * True when the mailbox is unchanged and on, and run and day limits have
   * room. `stored` counts files the current mail already stored, not yet in the
   * tally.
   */
  const mayBringIn = async (stored: number): Promise<boolean> => {
    const current = await inOrg((db) => getAccountRow(orgId, db));
    if (!current || !current.enabled || !sameMailbox(current, row)) {
      return false;
    }
    if ((tally.received ?? 0) + stored >= MAX_FILES_PER_RUN) {
      tally.pausedBy = "run_limit";
      return false;
    }
    const since = new Date(Date.now() - DAY_MS);
    const day = await inOrg((db) => countSourceFilesSince(db, orgId, since));
    if (day >= MAX_FILES_PER_DAY) {
      tally.pausedBy = "day_limit";
      return false;
    }
    return true;
  };
  const shouldStop = async () => !(await mayBringIn(0));

  const outcome = await pollMailbox(
    inOrg,
    orgId,
    createMessageHandler(orgId, tally, handlerDeps(inOrg), mayBringIn),
    {
      shouldStop,
      // Three polls run at once, so one slow server must not hold a slot long.
      totalTimeoutMs: 3 * 60_000,
      onSkipped: (info) => recordGivenUp(inOrg, orgId, row.id, info),
      tally,
    },
  );

  let queued = 0;
  try {
    queued = await sweep(inOrg, orgId);
  } catch {
    log.warn("sweep failed");
  }
  const status = outcome.kind === "ok" ? "ok" : outcome.code;
  log.info("mailbox run finished", {
    status,
    received: tally.received ?? 0,
    known: tally.known ?? 0,
    queued,
  });
  return { status };
}
