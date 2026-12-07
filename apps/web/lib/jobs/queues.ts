import { Queue } from "bullmq";
import IORedis from "ioredis";
import { createLogger } from "../logging";
import type { QueueName, JobPayload } from "./types";

const log = createLogger("jobs");

/** How long a producer call waits for Redis before it gives up. */
export const PRODUCER_TIMEOUT_MS = 5000;

/** Thrown by `enqueue` when Redis cannot be reached in time. Actions catch it. */
export class QueueUnavailableError extends Error {
  constructor(message = "Job queue is unavailable", options?: ErrorOptions) {
    super(message, options);
    this.name = "QueueUnavailableError";
  }
}

function requireRedisUrl(): string {
  const url = process.env.REDIS_URL;
  if (!url) {
    throw new Error(
      "REDIS_URL not set — cannot enqueue jobs. Configure it in .env.local or your deployment.",
    );
  }
  return url;
}

// Worker connection, shared by the workers and the repeatable-job
// schedulers in worker.ts. BullMQ needs maxRetriesPerRequest: null here so
// workers wait for Redis forever. Lazy so importing this module never
// connects until first use.
let connection: IORedis | null = null;

export function getRedisConnection(): IORedis {
  if (!connection) {
    connection = new IORedis(requireRedisUrl(), {
      maxRetriesPerRequest: null, // BullMQ requirement
    });
  }
  return connection;
}

// Producer connection (web app). Fails fast instead of waiting for Redis:
// no offline queue, so a command sent while disconnected is rejected at
// once and can never be delivered later (no double-run). It keeps
// reconnecting by itself, so later calls work once Redis is back.
let producer: IORedis | null = null;
let outageLogged = false;

function getProducerConnection(): IORedis {
  if (!producer) {
    const client = new IORedis(requireRedisUrl(), {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      autoResendUnfulfilledCommands: false,
      connectTimeout: PRODUCER_TIMEOUT_MS,
      commandTimeout: PRODUCER_TIMEOUT_MS,
      retryStrategy: (times) => Math.min(times * 200, 2000),
    });
    // Without a listener ioredis logs "Unhandled error event" on every
    // retry. Log once per outage, again after the next successful connect.
    client.on("error", (err: Error) => {
      if (outageLogged) return;
      outageLogged = true;
      log.warn("redis unavailable for job producer", {
        errorMessage: err.message,
      });
    });
    client.on("ready", () => {
      if (outageLogged) log.info("redis available again for job producer");
      outageLogged = false;
    });
    producer = client;
  }
  return producer;
}

async function producerReady(): Promise<IORedis> {
  const client = getProducerConnection();
  if (client.status === "ready") return client;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off("ready", onReady);
      reject(new QueueUnavailableError());
    }, PRODUCER_TIMEOUT_MS);
    const onReady = () => {
      clearTimeout(timer);
      resolve();
    };
    client.once("ready", onReady);
  });
  return client;
}

/** Health check: resolves with Redis's reply, rejects within the timeout. */
export async function pingRedis(): Promise<string> {
  return (await producerReady()).ping();
}

const queueRegistry = new Map<QueueName, Queue>();

// Queues are created only once the producer connection is ready: BullMQ
// needs Redis online while a Queue is instantiated.
async function getQueue(name: QueueName): Promise<Queue> {
  const client = await producerReady();
  let q = queueRegistry.get(name);
  if (!q) {
    q = new Queue(name, { connection: client });
    // Queue re-emits connection errors; the producer already logged them.
    q.on("error", () => {});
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

/**
 * Adds a job. Rejects with QueueUnavailableError when Redis cannot be
 * reached within PRODUCER_TIMEOUT_MS. The command is never queued for later.
 */
export async function enqueue<Q extends QueueName>(
  queue: Q,
  payload: JobPayload<Q>,
  opts: Partial<typeof DEFAULT_JOB_OPTS> = {},
): Promise<{ id: string }> {
  requireRedisUrl(); // a missing config is a plain error, not an outage
  let job;
  try {
    job = await (
      await getQueue(queue)
    ).add(queue, payload, {
      ...DEFAULT_JOB_OPTS,
      ...opts,
    });
  } catch (err) {
    if (err instanceof QueueUnavailableError) throw err;
    throw new QueueUnavailableError(undefined, { cause: err });
  }
  // BullMQ assigns an id on every successful add. Treat the absence
  // as a runtime invariant violation so callers tracking jobs by id
  // never get a silently-empty string.
  if (!job.id) {
    throw new Error(`enqueue: BullMQ assigned no id for queue "${queue}"`);
  }
  return { id: job.id };
}

export function getRegisteredQueues(): Queue[] {
  return Array.from(queueRegistry.values());
}
