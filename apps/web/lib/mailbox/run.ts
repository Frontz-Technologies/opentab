import "server-only";
import { UnrecoverableError } from "bullmq";
import { z } from "zod";
import {
  claimExpiredNotInvoiceFiles,
  claimUnsettledSources,
  countSourceFilesSince,
  listWaitingSources,
  releaseUnsettledTries,
  restoreExpiredFile,
} from "@/lib/documents";
import { deleteSourceFile } from "@/lib/expenses";
import { getAiSettings, getAiSettingsSecret, isFeatureEnabled } from "@/lib/ai";
import { enqueueSourceRead } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { getAccountRow, isMailboxEnabled } from "./account";
import { createMessageHandler } from "./handle-message";
import {
  MAX_FILES_PER_DAY,
  MAX_FILES_PER_RUN,
  MAX_RECENT_SKIPPED,
  NOT_INVOICE_KEEP_DAYS,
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
              name: "",
              date: typeof i.date === "string" ? i.date.slice(0, 10) : null,
              uid: i.uid,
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
  orgId: string,
  accountId: string,
  info: { uid: number; date: Date | null },
): Promise<void> {
  const state = await readSyncState(orgId, accountId);
  const stored = state?.lastCountsJson;
  const item: SkippedItem = {
    reason: "handler_failed",
    name: "",
    date: info.date ? info.date.toISOString().slice(0, 10) : null,
    uid: info.uid,
  };
  await writeSyncState(orgId, accountId, {
    lastCountsJson: mergeCounts(
      typeof stored === "object" && stored !== null ? stored : {},
      { givenUp: [item] },
    ),
  });
}

/**
 * Queues stored files that nobody is reading: a job lost between storing and
 * queueing, files that waited for AI, files of a mailbox that was paused. Only
 * while the mailbox is on, so a disconnected mailbox sends nothing more.
 */
async function sweep(orgId: string): Promise<number> {
  if (!(await isMailboxEnabled(orgId))) return 0;
  // Files waiting for AI are queued only once AI could read them, so a switched
  // off organisation does not fill the read queue with no-op jobs.
  const settings = await getAiSettings(orgId);
  const aiReady =
    isFeatureEnabled("extraction") &&
    !(settings && (!settings.enabled || !settings.receiptExtractionEnabled)) &&
    (await getAiSettingsSecret(orgId, "extraction")) !== null;
  const before = new Date(Date.now() - SWEEP_AFTER_MS);
  const waiting = await listWaitingSources(orgId, before, 50, {
    includeNoAi: aiReady,
  });
  // Read and saved, but settling failed: a few more tries, spaced out.
  const claimed = await claimUnsettledSources(orgId, before);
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
  await releaseUnsettledTries(
    orgId,
    claimed.filter((id) => !sent.has(id)),
    new Date(before.getTime() - 1),
  );
  return queued;
}

/**
 * Removes the stored file of mail judged not to be an invoice, a month after
 * it arrived. The row, hash and name stay, so the file is not imported again.
 * A delete that fails puts the path back and is tried again by a later run.
 */
async function removeOldNonInvoices(orgId: string): Promise<void> {
  const cutoff = new Date(Date.now() - NOT_INVOICE_KEEP_DAYS * DAY_MS);
  for (const { id, filePath } of await claimExpiredNotInvoiceFiles(
    orgId,
    cutoff,
  )) {
    try {
      await deleteSourceFile(orgId, filePath);
    } catch {
      await restoreExpiredFile(orgId, id, filePath);
    }
  }
}

/**
 * One poll of one organisation's mailbox: new mails go through the handler,
 * at most 20 new files per run and 100 per day (the cursor stays where it
 * stopped, so a later run continues), then stored files that wait are queued
 * again. A refused login or any other error ends the run quietly with its
 * code saved; the tick decides when to try again. Logs hold counts and codes
 * only.
 */
export async function processMailboxPoll(
  rawPayload: unknown,
): Promise<{ status: string }> {
  const parsed = payloadSchema.safeParse(rawPayload);
  if (!parsed.success) throw new UnrecoverableError("invalid_payload");
  const { orgId } = parsed.data;

  const row = await getAccountRow(orgId);
  if (!row || !row.enabled) {
    // The retention of old files does not depend on the mailbox being on.
    await removeOldNonInvoices(orgId).catch(() =>
      log.warn("removing old files failed"),
    );
    return { status: "not_configured" };
  }

  const previous = await readSyncState(orgId, row.id);
  const tally: Partial<RunCounts> = {
    ...emptyCounts(),
    givenUp: storedGivenUp(previous?.lastCountsJson),
  };
  /**
   * Whether the run may bring in one more file: this is still the same
   * mailbox and it is on, and the run and day limits have room. `stored` is
   * what the current mail has already stored, not yet in the tally.
   */
  const mayBringIn = async (stored: number): Promise<boolean> => {
    const current = await getAccountRow(orgId);
    if (!current || !current.enabled || current.id !== row.id) return false;
    if ((tally.received ?? 0) + stored >= MAX_FILES_PER_RUN) {
      tally.pausedBy = "run_limit";
      return false;
    }
    const day = await countSourceFilesSince(
      orgId,
      new Date(Date.now() - DAY_MS),
    );
    if (day >= MAX_FILES_PER_DAY) {
      tally.pausedBy = "day_limit";
      return false;
    }
    return true;
  };
  const shouldStop = async () => !(await mayBringIn(0));

  const outcome = await pollMailbox(
    orgId,
    createMessageHandler(orgId, tally, undefined, mayBringIn),
    {
      shouldStop,
      // Three polls run at once, so one slow server must not hold a slot long.
      totalTimeoutMs: 3 * 60_000,
      onSkipped: (info) => recordGivenUp(orgId, row.id, info),
      tally,
    },
  );

  let queued = 0;
  try {
    queued = await sweep(orgId);
  } catch {
    log.warn("sweep failed");
  }
  try {
    await removeOldNonInvoices(orgId);
  } catch {
    log.warn("removing old files failed");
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
