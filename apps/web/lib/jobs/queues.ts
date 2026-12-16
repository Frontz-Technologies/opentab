import { Queue } from "bullmq";
import IORedis from "ioredis";
import { createLogger } from "../logging";
import {
  ENQUEUE_DEADLINE_MS,
  QueueUnavailableError,
  withDeadline,
} from "./deadline";
import {
  getProducerConnection,
  requireRedisUrl,
  waitForReady,
} from "./producer";
import { QUEUE, type QueueName, type JobPayload } from "./types";

const log = createLogger("jobs");

// Worker connection, shared by the workers and the schedulers in worker.ts.
// BullMQ needs maxRetriesPerRequest: null here so workers wait for Redis
// forever. Lazy so importing this module never connects until first use.
let connection: IORedis | null = null;

export function getRedisConnection(): IORedis {
  if (!connection) {
    connection = new IORedis(requireRedisUrl(), {
      maxRetriesPerRequest: null, // BullMQ requirement
    });
  }
  return connection;
}

const queueRegistry = new Map<QueueName, Queue>();
const starting = new Map<QueueName, Promise<Queue>>();
let workerMode = false;

/**
 * Called first thing in the worker process. From then on queues use the
 * patient worker connection and no call has a deadline, so the worker waits
 * for Redis instead of failing. Must run before any queue is created.
 */
export function runAsWorker(): void {
  if (queueRegistry.size > 0 || starting.size > 0) {
    throw new Error("runAsWorker must run before any queue is created");
  }
  workerMode = true;
}

// BullMQ re-emits connection errors on the Queue. The connection already
// logged them; a listener keeps Node from treating them as unhandled.
function ignoreQueueError(): void {}

// A Queue is created only on a ready connection and kept only once its own
// start-up worked. BullMQ needs Redis online while it starts a Queue, so one
// that failed to start is closed and never cached. skipVersionCheck is
// inherited by the JobScheduler BullMQ creates lazily on the Queue, so it runs
// no INFO start-up command that could fail once and stay cached for good.
async function startQueue(name: QueueName, client: IORedis): Promise<Queue> {
  const q = new Queue(name, { connection: client, skipVersionCheck: true });
  q.on("error", ignoreQueueError);
  try {
    await q.waitUntilReady();
  } catch (err) {
    void q.close().catch(ignoreQueueError);
    throw err;
  }
  return q;
}

/**
 * Runs `fn` on the producer connection under one deadline that covers the
 * wait for Redis, Queue start-up and the command. Any failure becomes
 * QueueUnavailableError. After the deadline the caller has been told
 * "failed", so nothing may run later when Redis comes back: `fn` calls
 * `live()` before each step that would send a command.
 */
async function withProducer<T>(
  fn: (client: IORedis, live: () => void) => Promise<T>,
  deadlineMs: number = ENQUEUE_DEADLINE_MS,
): Promise<T> {
  requireRedisUrl(); // a missing config is a plain error, not an outage
  let expired = false;
  const live = () => {
    if (expired) throw new QueueUnavailableError();
  };
  try {
    return await withDeadline(
      (async () => {
        const client = getProducerConnection();
        await waitForReady(client);
        live();
        return fn(client, live);
      })(),
      deadlineMs,
    );
  } catch (err) {
    expired = true;
    if (err instanceof QueueUnavailableError) throw err;
    throw new QueueUnavailableError(undefined, { cause: err });
  }
}

function getWorkerQueue(name: QueueName): Queue {
  let q = queueRegistry.get(name);
  if (!q) {
    q = new Queue(name, { connection: getRedisConnection() });
    q.on("error", ignoreQueueError);
    queueRegistry.set(name, q);
  }
  return q;
}

async function getProducerQueue(
  name: QueueName,
  client: IORedis,
): Promise<Queue> {
  const cached = queueRegistry.get(name);
  if (cached) return cached;
  let pending = starting.get(name);
  if (!pending) {
    pending = startQueue(name, client)
      .then((q) => {
        queueRegistry.set(name, q);
        return q;
      })
      .finally(() => starting.delete(name));
    starting.set(name, pending);
  }
  return pending;
}

/**
 * Runs a queue call. In the web app the whole call (wait for Redis, Queue
 * start-up, the command) shares one deadline and any failure becomes
 * QueueUnavailableError. In the worker there is no deadline.
 */
async function withQueue<T>(
  name: QueueName,
  fn: (q: Queue) => Promise<T>,
): Promise<T> {
  if (workerMode) {
    requireRedisUrl();
    return fn(getWorkerQueue(name));
  }
  return withProducer(async (client, live) => {
    const q = await getProducerQueue(name, client);
    live();
    return fn(q);
  });
}

// Shorter than ENQUEUE_DEADLINE_MS so the health route answers within 3 s.
const PING_DEADLINE_MS = ENQUEUE_DEADLINE_MS - 500;

/** Health check: Redis's reply to PING, or QueueUnavailableError within PING_DEADLINE_MS. */
export function pingRedis(): Promise<string> {
  return withProducer((client) => client.ping(), PING_DEADLINE_MS);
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
  // Same id twice: the second add is ignored. Makes a retry after a lost
  // reply safe. Must not contain ":" and must not be only digits.
  jobId?: string;
}

export async function enqueue<Q extends QueueName>(
  queue: Q,
  payload: JobPayload<Q>,
  opts: EnqueueOpts = {},
): Promise<{ id: string }> {
  const job = await withQueue(queue, (q) =>
    q.add(queue, payload, { ...DEFAULT_JOB_OPTS, ...opts }),
  );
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
  await withQueue(QUEUE.MYDATA_SYNC, (q) =>
    q.upsertJobScheduler(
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
    ),
  );
}

export async function unscheduleMydataSync(orgId: string): Promise<void> {
  await withQueue(QUEUE.MYDATA_SYNC, (q) =>
    q.removeJobScheduler(mydataSchedulerId(orgId)),
  );
}

/** Org ids that have a scheduler right now (read from Redis). */
export async function listMydataScheduledOrgIds(): Promise<string[]> {
  const schedulers = await withQueue(QUEUE.MYDATA_SYNC, (q) =>
    q.getJobSchedulers(),
  );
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
  await withQueue(QUEUE.MAILBOX_POLL_TICK, (q) =>
    q.upsertJobScheduler(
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
    ),
  );
}

export const MYDATA_RECONCILE_INTERVAL_MS = 15 * 60 * 1000;

/**
 * One repeating job that puts the myDATA schedulers back in line with the
 * credentials. A save made while Redis was down leaves no scheduler; this
 * heals it without a restart.
 */
export async function scheduleMydataReconcile(): Promise<void> {
  await withQueue(QUEUE.MYDATA_RECONCILE, (q) =>
    q.upsertJobScheduler(
      "mydata-reconcile",
      { every: MYDATA_RECONCILE_INTERVAL_MS },
      {
        name: QUEUE.MYDATA_RECONCILE,
        data: {},
        opts: {
          attempts: 1,
          removeOnComplete: { age: 60 * 60, count: 20 },
          removeOnFail: { age: 60 * 60 * 24, count: 100 },
        },
      },
    ),
  );
}

export const OUTBOX_DRAIN_INTERVAL_MS = 60 * 1000;

/** One repeating job that moves saved outbox rows to their queues. */
export async function scheduleOutboxDrain(): Promise<void> {
  await withQueue(QUEUE.OUTBOX_DRAIN, (q) =>
    q.upsertJobScheduler(
      "outbox-drain",
      { every: OUTBOX_DRAIN_INTERVAL_MS },
      {
        name: QUEUE.OUTBOX_DRAIN,
        data: {},
        opts: {
          attempts: 1,
          removeOnComplete: { age: 60 * 60, count: 20 },
          removeOnFail: { age: 60 * 60 * 24, count: 100 },
        },
      },
    ),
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
  await withQueue(QUEUE.MYDATA_SYNC, (q) => q.setGlobalConcurrency(1));
}

/** At most one PDF sweep runs at a time across all worker processes (host spacing relies on it). */
export async function limitDocumentFetchConcurrency(): Promise<void> {
  await withQueue(QUEUE.DOCUMENT_FETCH, (q) => q.setGlobalConcurrency(1));
}

export function getRegisteredQueues(): Queue[] {
  return Array.from(queueRegistry.values());
}
