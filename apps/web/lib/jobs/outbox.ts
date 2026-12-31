import type { JobsOptions } from "bullmq";
import type { Db } from "@opentab/db";
import { jobOutbox } from "@opentab/db/schema";
import { system } from "@/lib/tenancy/system";
import { createLogger } from "@/lib/logging";
import { enqueue } from "./queues";
import { QUEUE, type QueueName, type JobPayload } from "./types";

const log = createLogger("jobs:outbox");

/** Max delivery attempts before a row is marked failed (failedAt) and abandoned. */
const OUTBOX_MAX_ATTEMPTS = 10;

/**
 * Tries 1, 2, 4 ... 64 minutes apart, for work the queue default of 3 tries
 * 5 seconds apart would give up on too soon.
 */
const LONG_RETRY = {
  attempts: 8,
  backoff: { type: "exponential" as const, delay: 60_000 },
};

/** Job options of the queues that need more than the queue default. */
const QUEUE_RETRY: Partial<Record<string, JobsOptions>> = {
  // A lost cancel stays "running" for 15 minutes before another may take it over.
  [QUEUE.SEND_DOCUMENT]: LONG_RETRY,
  // Nothing else knows the key of an object to delete: an outage of storage is
  // waited out, and a job that still failed is kept for a retry by hand.
  [QUEUE.DELETE_STORED_FILES]: { ...LONG_RETRY, removeOnFail: false },
};

/**
 * Insert a single outbox row inside an existing transaction.
 * Never touches Redis; the row is delivered later by `drainOutbox`.
 */
export async function enqueueInTx<Q extends QueueName>(
  tx: Pick<Db, "insert">,
  orgId: string,
  queue: Q,
  payload: JobPayload<Q>,
  { notBefore }: { notBefore?: Date } = {},
): Promise<string> {
  const [row] = await tx
    .insert(jobOutbox)
    .values({ orgId, queue, payload, nextAttemptAt: notBefore })
    .returning({ id: jobOutbox.id });
  return row.id;
}

/**
 * Claims due outbox rows with SKIP LOCKED, delivers outside a transaction. A
 * stalled send retries with the same jobId, so delivery runs once.
 */
export async function drainOutbox(): Promise<{
  sent: number;
  failed: number;
  dead: number;
}> {
  const rows = await system.claimDueOutboxRows(50);
  let sent = 0;
  let failed = 0;
  let dead = 0;

  for (const row of rows) {
    try {
      if (!Object.values(QUEUE).includes(row.queue as QueueName)) {
        throw new Error("unknown queue");
      }
      await enqueue(row.queue as QueueName, row.payload as never, {
        jobId: row.id,
        ...QUEUE_RETRY[row.queue],
      });
      await system.deleteOutboxRow(row);
      sent++;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const lastError = errorMessage.slice(0, 500);
      const giveUp = row.attempts >= OUTBOX_MAX_ATTEMPTS;
      try {
        await system.markOutboxRowFailed(row, lastError, giveUp);
      } catch (bookkeepingErr) {
        log.error("outbox bookkeeping update failed", {
          rowId: row.id,
          orgId: row.orgId,
          queue: row.queue,
          attempts: row.attempts,
          errorMessage:
            bookkeepingErr instanceof Error
              ? bookkeepingErr.message.slice(0, 500)
              : String(bookkeepingErr),
        });
      }
      if (giveUp) {
        // Never the payload. Reset steps: job-outbox schema.
        log.error("outbox row gave up", {
          rowId: row.id,
          orgId: row.orgId,
          queue: row.queue,
          attempts: row.attempts,
          errorMessage,
        });
        dead++;
      } else {
        log.warn("outbox row failed, will retry", {
          rowId: row.id,
          orgId: row.orgId,
          queue: row.queue,
          attempts: row.attempts,
          errorMessage,
        });
        failed++;
      }
    }
  }

  return { sent, failed, dead };
}
