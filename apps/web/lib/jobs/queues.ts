import { Queue } from "bullmq";
import IORedis from "ioredis";
import { createLogger } from "../logging";
import {
  ENQUEUE_DEADLINE_MS,
  QueueUnavailableError,
  withDeadline,
} from "./deadline";
import { getFailFastRedis, requireRedisUrl, waitForReady } from "../redis";
import { QUEUE, type QueueName, type JobPayload } from "./types";

const log = createLogger("jobs");

// Shared by workers and schedulers in worker.ts. maxRetriesPerRequest: null
// makes BullMQ wait for Redis forever; lazy so importing never connects.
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
 * Called first in the worker process, before any queue is created. Queues then
 * use the patient worker connection and no call has a deadline.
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

// skipVersionCheck avoids an INFO start-up command that could fail once and
// stay cached; a Queue that fails to start is closed, never cached.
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
 * One deadline covers waiting for Redis, Queue start-up and the command;
 * failures become QueueUnavailableError. fn calls live() before each command so
 * nothing runs after the deadline.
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
        const client = getFailFastRedis();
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
 * In the web app the whole call shares one deadline and failures become
 * QueueUnavailableError; in the worker there is no deadline.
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

// removeOnFail caps age and count so a runaway producer cannot OOM Redis before
// the 7-day window expires.
const DEFAULT_JOB_OPTS = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 5000 },
  removeOnComplete: { age: 60 * 60 * 24, count: 1000 }, // 24h / 1k
  removeOnFail: { age: 60 * 60 * 24 * 7, count: 1000 }, // 7d / 1k
};

export interface EnqueueOpts extends Partial<
  Omit<typeof DEFAULT_JOB_OPTS, "removeOnFail">
> {
  /** False keeps a failed job until someone retries or removes it. */
  removeOnFail?: typeof DEFAULT_JOB_OPTS.removeOnFail | false;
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
  // Missing id is a runtime invariant violation; callers tracking jobs by id
  // must never get an empty string.
  if (!job.id) {
    throw new Error(`enqueue: BullMQ assigned no id for queue "${queue}"`);
  }
  return { id: job.id };
}

// Integration sync. One job scheduler per (kind, organisation). BullMQ rejects a
// custom id that contains ":", so ids use "-".
const SYNC_SCHEDULER_PREFIX = "sync-";
const KIND = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SYNC_SCHEDULER_ID = new RegExp(
  `^${SYNC_SCHEDULER_PREFIX}([a-z0-9-]+)-(${UUID})$`,
);

export function integrationSchedulerId(kind: string, orgId: string): string {
  if (!KIND.test(kind)) throw new Error(`Bad integration kind "${kind}"`);
  return `${SYNC_SCHEDULER_PREFIX}${kind}-${orgId}`;
}

/** Creates or updates the scheduler. Safe to call on every save and boot. */
export async function scheduleIntegrationSync(
  kind: string,
  orgId: string,
  everyMs: number,
): Promise<void> {
  await withQueue(QUEUE.INTEGRATION_SYNC, (q) =>
    q.upsertJobScheduler(
      integrationSchedulerId(kind, orgId),
      { every: everyMs },
      {
        name: QUEUE.INTEGRATION_SYNC,
        data: { orgId, kind, trigger: "schedule" },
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

export async function unscheduleIntegrationSync(
  kind: string,
  orgId: string,
): Promise<void> {
  await withQueue(QUEUE.INTEGRATION_SYNC, (q) =>
    q.removeJobScheduler(integrationSchedulerId(kind, orgId)),
  );
}

/** The (kind, org) pairs that have a scheduler right now, with its interval (read from Redis). */
export async function listIntegrationSchedulers(): Promise<
  { kind: string; orgId: string; everyMs: number | undefined }[]
> {
  const schedulers = await withQueue(QUEUE.INTEGRATION_SYNC, (q) =>
    q.getJobSchedulers(),
  );
  return schedulers.flatMap((s) => {
    const m = SYNC_SCHEDULER_ID.exec(s.key);
    return m ? [{ kind: m[1]!, orgId: m[2]!, everyMs: s.every }] : [];
  });
}

/**
 * Queues one sync for the org and kind. While one is waiting or running for the
 * same pair a second manual add is dropped, so Sync now cannot pile up runs.
 */
export function enqueueIntegrationSync(
  kind: string,
  orgId: string,
  trigger: "manual" | "continue",
  opts: { delay?: number } = {},
): Promise<{ id: string }> {
  return enqueue(
    QUEUE.INTEGRATION_SYNC,
    { orgId, kind, trigger },
    {
      // A follow-up is queued from inside the running job, so it must not be
      // dropped as a duplicate of that job.
      ...(trigger === "manual"
        ? { deduplication: { id: integrationSchedulerId(kind, orgId) } }
        : {}),
      delay: opts.delay,
    },
  );
}

// The ids an earlier release used: `mydata-sync-<org>` in queue `mydata-sync`
// and `mydata-reconcile` in queue `mydata-reconcile`. Read and removed by the
// first reconcile; nothing creates them any more.
const LEGACY_MYDATA_PREFIX = "mydata-sync-";

export async function listLegacyMydataSchedulerOrgIds(): Promise<string[]> {
  const schedulers = await withQueue(QUEUE.MYDATA_SYNC, (q) =>
    q.getJobSchedulers(),
  );
  return schedulers
    .map((s) => s.key)
    .filter((k) => k.startsWith(LEGACY_MYDATA_PREFIX))
    .map((k) => k.slice(LEGACY_MYDATA_PREFIX.length));
}

export async function removeLegacyMydataScheduler(
  orgId: string,
): Promise<void> {
  await withQueue(QUEUE.MYDATA_SYNC, (q) =>
    q.removeJobScheduler(`${LEGACY_MYDATA_PREFIX}${orgId}`),
  );
}

export async function removeLegacyMydataReconcile(): Promise<void> {
  await withQueue(QUEUE.MYDATA_RECONCILE, (q) =>
    q.removeJobScheduler("mydata-reconcile"),
  );
}

/**
 * Drops a second add while a read is waiting or running, and accepts it again
 * once it ends, so a file that waited for AI is read later. Failed reads retry 3
 * times, a minute apart.
 */
export function enqueueSourceRead(
  orgId: string,
  inboxItemId: string,
): Promise<{ id: string }> {
  return enqueue(
    QUEUE.PROCESS_SOURCE_RECORD,
    { orgId, inboxItemId },
    {
      deduplication: { id: `process-source-${inboxItemId}` },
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

export const INTEGRATION_RECONCILE_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Heals integration schedulers left missing when a save happened while Redis
 * was down, without a restart.
 */
export async function scheduleIntegrationReconcile(): Promise<void> {
  await withQueue(QUEUE.INTEGRATION_RECONCILE, (q) =>
    q.upsertJobScheduler(
      "integration-reconcile",
      { every: INTEGRATION_RECONCILE_INTERVAL_MS },
      {
        name: QUEUE.INTEGRATION_RECONCILE,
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
 * Drops a second poll while one is waiting or running; accepts the next add
 * once it ends. One try only: the next tick is the retry, so a refused login is
 * not hammered.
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

/** At most one integration sync runs at a time across all worker processes. */
export async function limitIntegrationSyncConcurrency(): Promise<void> {
  await withQueue(QUEUE.INTEGRATION_SYNC, (q) => q.setGlobalConcurrency(1));
}

/** At most one PDF sweep runs at a time across all worker processes (host spacing relies on it). */
export async function limitDocumentFetchConcurrency(): Promise<void> {
  await withQueue(QUEUE.DOCUMENT_FETCH, (q) => q.setGlobalConcurrency(1));
}

export function getRegisteredQueues(): Queue[] {
  return Array.from(queueRegistry.values());
}
