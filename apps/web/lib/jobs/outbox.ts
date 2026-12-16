import { sql, eq, and } from "drizzle-orm";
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

type ClaimedRow = {
  id: string;
  org_id: string;
  queue: string;
  payload: unknown;
  attempts: number;
};

/**
 * Claim due outbox rows (single UPDATE ... FOR UPDATE SKIP LOCKED) and deliver them
 * outside any transaction, deleting on success and recording backoff/errors on failure.
 */
export async function drainOutbox(): Promise<{
  sent: number;
  failed: number;
  dead: number;
}> {
  const result = (await db.execute(sql`
    UPDATE job_outbox
    SET attempts = attempts + 1,
        next_attempt_at = now() + make_interval(secs => LEAST(3600, 60 * power(2, attempts)))
    WHERE id IN (
      SELECT id FROM job_outbox
      WHERE failed_at IS NULL AND next_attempt_at <= now()
      ORDER BY next_attempt_at
      LIMIT 50
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, org_id, queue, payload, attempts
  `)) as unknown as { rows: ClaimedRow[] };

  const rows = result.rows ?? [];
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
        .where(and(eq(jobOutbox.id, row.id), eq(jobOutbox.orgId, row.org_id)));
      sent++;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const lastError = errorMessage.slice(0, 500);
      const giveUp = row.attempts >= OUTBOX_MAX_ATTEMPTS;
      try {
        await db
          .update(jobOutbox)
          .set({ lastError, ...(giveUp ? { failedAt: new Date() } : {}) })
          .where(
            and(eq(jobOutbox.id, row.id), eq(jobOutbox.orgId, row.org_id)),
          );
      } catch (bookkeepingErr) {
        log.error("outbox bookkeeping update failed", {
          rowId: row.id,
          orgId: row.org_id,
          queue: row.queue,
          attempts: row.attempts,
          errorMessage:
            bookkeepingErr instanceof Error
              ? bookkeepingErr.message.slice(0, 500)
              : String(bookkeepingErr),
        });
      }
      if (giveUp) {
        log.error("outbox row gave up", {
          rowId: row.id,
          orgId: row.org_id,
          queue: row.queue,
          attempts: row.attempts,
          errorMessage,
        });
        dead++;
      } else {
        log.warn("outbox row failed, will retry", {
          rowId: row.id,
          orgId: row.org_id,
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
