import { Queue } from "bullmq";
import IORedis from "ioredis";
import { QUEUE, type QueueName, type JobPayload } from "./types";

// Single Redis connection reused across queues + workers in this
// process. Lazy so importing this module from a server action never
// connects until the first enqueue.
let connection: IORedis | null = null;

export function getRedisConnection(): IORedis {
  if (!connection) {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error(
        "REDIS_URL not set — cannot enqueue jobs. Configure it in .env.local or your deployment.",
      );
    }
    connection = new IORedis(url, {
      maxRetriesPerRequest: null, // BullMQ requirement
    });
  }
  return connection;
}

const queueRegistry = new Map<QueueName, Queue>();

function getQueue(name: QueueName): Queue {
  let q = queueRegistry.get(name);
  if (!q) {
    q = new Queue(name, { connection: getRedisConnection() });
    queueRegistry.set(name, q);
  }
  return q;
}

// Default retry policy: 3 attempts, exponential backoff starting 5s.
// Override per-job via the third argument to enqueue() when needed.
//
// removeOnFail caps both age AND count so a runaway producer that
// fails every job indefinitely cannot OOM Redis before the 7-day
// window starts expiring. The 1000-job cap matches removeOnComplete;
// high-volume queues should pass tighter limits via the opts arg.
const DEFAULT_JOB_OPTS = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 5000 },
  removeOnComplete: { age: 60 * 60 * 24, count: 1000 }, // 24h / 1k
  removeOnFail: { age: 60 * 60 * 24 * 7, count: 1000 }, // 7d / 1k
};

interface EnqueueOpts extends Partial<typeof DEFAULT_JOB_OPTS> {
  // A second add with the same id is dropped while the first job is waiting
  // or running (no ttl).
  deduplication?: { id: string; ttl?: number };
  delay?: number;
}

export async function enqueue<Q extends QueueName>(
  queue: Q,
  payload: JobPayload<Q>,
  opts: EnqueueOpts = {},
): Promise<{ id: string }> {
  const job = await getQueue(queue).add(queue, payload, {
    ...DEFAULT_JOB_OPTS,
    ...opts,
  });
  // BullMQ assigns an id on every successful add. Treat the absence
  // as a runtime invariant violation so callers tracking jobs by id
  // never get a silently-empty string.
  if (!job.id) {
    throw new Error(`enqueue: BullMQ assigned no id for queue "${queue}"`);
  }
  return { id: job.id };
}

// myDATA inbound sync. One job scheduler per organisation. BullMQ rejects a
// custom id that contains ":", so ids use "-".
export const MYDATA_SYNC_INTERVAL_MS = 4 * 60 * 60 * 1000;
const MYDATA_SCHEDULER_PREFIX = "mydata-sync-";

export function mydataSchedulerId(orgId: string): string {
  return `${MYDATA_SCHEDULER_PREFIX}${orgId}`;
}

/** Creates or updates the org's scheduler. Safe to call on every save and boot. */
export async function scheduleMydataSync(orgId: string): Promise<void> {
  await getQueue(QUEUE.MYDATA_SYNC).upsertJobScheduler(
    mydataSchedulerId(orgId),
    { every: MYDATA_SYNC_INTERVAL_MS },
    {
      name: QUEUE.MYDATA_SYNC,
      data: { orgId, trigger: "schedule" },
      opts: {
        attempts: 3,
        backoff: { type: "exponential", delay: 60_000 },
        removeOnComplete: DEFAULT_JOB_OPTS.removeOnComplete,
        removeOnFail: DEFAULT_JOB_OPTS.removeOnFail,
      },
    },
  );
}

export async function unscheduleMydataSync(orgId: string): Promise<void> {
  await getQueue(QUEUE.MYDATA_SYNC).removeJobScheduler(
    mydataSchedulerId(orgId),
  );
}

/** Org ids that have a scheduler right now (read from Redis). */
export async function listMydataScheduledOrgIds(): Promise<string[]> {
  const schedulers = await getQueue(QUEUE.MYDATA_SYNC).getJobSchedulers();
  return schedulers
    .map((s) => s.key)
    .filter((k) => k.startsWith(MYDATA_SCHEDULER_PREFIX))
    .map((k) => k.slice(MYDATA_SCHEDULER_PREFIX.length));
}

/**
 * Queues one sync for the org. While one is waiting or running for the same
 * org a second add is dropped, so Sync now cannot pile up runs.
 */
export function enqueueMydataSync(
  orgId: string,
  trigger: "manual" | "continue",
  opts: { delay?: number } = {},
): Promise<{ id: string }> {
  return enqueue(
    QUEUE.MYDATA_SYNC,
    { orgId, trigger },
    {
      // A follow-up is queued from inside the running job, so it must not be
      // dropped as a duplicate of that job.
      ...(trigger === "manual"
        ? { deduplication: { id: mydataSchedulerId(orgId) } }
        : {}),
      delay: opts.delay,
    },
  );
}

/**
 * Queues the reading of one stored mail file. A second add for the same row is
 * dropped while a read is waiting or running, and accepted again once it has
 * ended, so a file that was waiting for AI can be read later. A failed read is
 * tried 3 times, a minute apart.
 */
export function enqueueSourceRead(
  orgId: string,
  inboundDocumentId: string,
): Promise<{ id: string }> {
  return enqueue(
    QUEUE.PROCESS_SOURCE_RECORD,
    { orgId, inboundDocumentId },
    {
      deduplication: { id: `process-source-${inboundDocumentId}` },
      backoff: { type: "exponential", delay: 60_000 },
    },
  );
}

export const MAILBOX_TICK_INTERVAL_MS = 10 * 60 * 1000;

/** One repeating tick for all mailboxes; it queues a poll per mailbox that is due. */
export async function scheduleMailboxTick(): Promise<void> {
  await getQueue(QUEUE.MAILBOX_POLL_TICK).upsertJobScheduler(
    "mailbox-poll-tick",
    { every: MAILBOX_TICK_INTERVAL_MS },
    {
      name: QUEUE.MAILBOX_POLL_TICK,
      data: {},
      opts: {
        attempts: 1,
        removeOnComplete: { age: 60 * 60, count: 20 },
        removeOnFail: { age: 60 * 60 * 24, count: 100 },
      },
    },
  );
}

/**
 * Queues one poll of a mailbox. While a poll of the same mailbox is waiting
 * or running, a second add is dropped; once it has ended (also when it
 * failed) the next add is accepted. One try only: the next tick is the retry,
 * so a refused login is not hammered.
 */
export function enqueueMailboxPoll(
  orgId: string,
  accountId: string,
): Promise<{ id: string }> {
  return enqueue(
    QUEUE.MAILBOX_POLL,
    { orgId },
    { attempts: 1, deduplication: { id: `mailbox-poll-${accountId}` } },
  );
}

/** At most one myDATA sync runs at a time across all worker processes. */
export async function limitMydataSyncConcurrency(): Promise<void> {
  await getQueue(QUEUE.MYDATA_SYNC).setGlobalConcurrency(1);
}

/** At most one PDF sweep runs at a time across all worker processes (host spacing relies on it). */
export async function limitDocumentFetchConcurrency(): Promise<void> {
  await getQueue(QUEUE.DOCUMENT_FETCH).setGlobalConcurrency(1);
}

export function getRegisteredQueues(): Queue[] {
  return Array.from(queueRegistry.values());
}
