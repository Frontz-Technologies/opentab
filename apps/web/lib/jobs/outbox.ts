import { sql, eq, and, inArray, isNull, lte } from "drizzle-orm";
import { jobOutbox } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { enqueue } from "./queues";
import { QUEUE, type QueueName, type JobPayload } from "./types";

const log = createLogger("jobs:outbox");

/** Max delivery attempts before a row is marked failed (failedAt) and abandoned. */
export const OUTBOX_MAX_ATTEMPTS = 10;

/**
 * Insert a single outbox row inside an existing transaction.
 * Never touches Redis; the row is delivered later by `drainOutbox`.
 */
export async function enqueueInTx<Q extends QueueName>(
  tx: Pick<typeof db, "insert">,
  orgId: string,
  queue: Q,
  payload: JobPayload<Q>,
): Promise<string> {
  const [row] = await tx
    .insert(jobOutbox)
    .values({ orgId, queue, payload })
    .returning({ id: jobOutbox.id });
  return row.id;
}

/**
 * Claim due outbox rows (single UPDATE ... FOR UPDATE SKIP LOCKED) and deliver them
 * outside any transaction, deleting on success and recording backoff/errors on failure.
 * The drain runs in the worker, which has no send deadline and only runs while Redis
 * is up. A send that stalls is retried later with the same jobId, so it runs once.
 */
export async function drainOutbox(): Promise<{
  sent: number;
  failed: number;
  dead: number;
}> {
  // Query builder, not db.execute(): postgres-js returns a bare array with no `.rows`.
  const rows = await db
    .update(jobOutbox)
    .set({
      attempts: sql`${jobOutbox.attempts} + 1`,
      nextAttemptAt: sql`now() + make_interval(secs => LEAST(3600, 60 * power(2, ${jobOutbox.attempts})))`,
    })
    .where(
      inArray(
        jobOutbox.id,
        db
          .select({ id: jobOutbox.id })
          .from(jobOutbox)
          .where(
            and(
              isNull(jobOutbox.failedAt),
              lte(jobOutbox.nextAttemptAt, sql`now()`),
            ),
          )
          .orderBy(jobOutbox.nextAttemptAt)
          .limit(50)
          .for("update", { skipLocked: true }),
      ),
    )
    .returning({
      id: jobOutbox.id,
      orgId: jobOutbox.orgId,
      queue: jobOutbox.queue,
      payload: jobOutbox.payload,
      attempts: jobOutbox.attempts,
    });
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
      });
      await db
        .delete(jobOutbox)
        .where(and(eq(jobOutbox.id, row.id), eq(jobOutbox.orgId, row.orgId)));
      sent++;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const lastError = errorMessage.slice(0, 500);
      const giveUp = row.attempts >= OUTBOX_MAX_ATTEMPTS;
      try {
        await db
          .update(jobOutbox)
          .set({ lastError, ...(giveUp ? { failedAt: new Date() } : {}) })
          .where(and(eq(jobOutbox.id, row.id), eq(jobOutbox.orgId, row.orgId)));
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
