import type { JobSchedulerTemplateOptions } from "bullmq";
import { getRedisConnection, getWorkerQueue } from "./queues";
import { QUEUE, type JobPayload, type QueueName } from "./types";

export type Schedule = {
  [Q in QueueName]: {
    /** Scheduler id; its jobs are "repeat:<id>:<time>". */
    id: string;
    queue: Q;
    /** Job name; the queue name when left out. */
    name?: string;
    repeat: { every: number } | { pattern: string; tz?: string };
    data: JobPayload<Q>;
    opts?: JobSchedulerTemplateOptions;
  };
}[QueueName];

const MINUTE = 60 * 1000;

const FX_RETRY = {
  attempts: 3,
  backoff: { type: "exponential", delay: MINUTE },
};

// One try: the next run is the retry.
const FREQUENT = {
  attempts: 1,
  removeOnComplete: { age: 60 * 60, count: 20 },
  removeOnFail: { age: 60 * 60 * 24, count: 100 },
};

/** Every fixed schedule. Integration sync has one per credential, not listed. */
export const SCHEDULES: readonly Schedule[] = [
  {
    id: "nightly-backup",
    queue: QUEUE.BACKUP,
    name: "nightly",
    repeat: { pattern: "0 0 * * *" },
    data: {},
  },
  {
    id: "cleanup-temp-files-daily",
    queue: QUEUE.CLEANUP_TEMP_FILES,
    repeat: { every: 24 * 60 * MINUTE },
    data: { ageHours: 24 },
  },
  {
    id: "fx-prewarm-rates-daily",
    queue: QUEUE.FX_PREWARM_RATES,
    // After the ECB publishes, about 16:00 CET.
    repeat: { pattern: "0 17 * * *", tz: "UTC" },
    data: {},
    opts: FX_RETRY,
  },
  {
    id: "fx-prune-cache-weekly",
    queue: QUEUE.FX_PRUNE_CACHE,
    repeat: { pattern: "0 3 * * 0", tz: "UTC" },
    data: { olderThanDays: 90 },
    opts: FX_RETRY,
  },
  {
    id: "mailbox-poll-tick",
    queue: QUEUE.MAILBOX_POLL_TICK,
    repeat: { every: 10 * MINUTE },
    data: {},
    opts: FREQUENT,
  },
  {
    // Heals integration schedulers missed while Redis was down.
    id: "integration-reconcile",
    queue: QUEUE.INTEGRATION_RECONCILE,
    repeat: { every: 15 * MINUTE },
    data: {},
    opts: FREQUENT,
  },
  {
    // The only way saved outbox rows reach their queues.
    id: "outbox-drain",
    queue: QUEUE.OUTBOX_DRAIN,
    repeat: { every: MINUTE },
    data: {},
    opts: FREQUENT,
  },
  {
    id: "document-fetch-sweep",
    queue: QUEUE.DOCUMENT_FETCH,
    repeat: { every: 5 * MINUTE },
    data: {},
    opts: {
      attempts: 1,
      removeOnComplete: { age: 60 * 60, count: 20 },
      removeOnFail: { age: 24 * 60 * 60, count: 50 },
    },
  },
  {
    id: "sweep-files-daily",
    queue: QUEUE.SWEEP_FILES,
    // After the nightly backup.
    repeat: { pattern: "0 2 * * *", tz: "UTC" },
    data: {},
  },
];

/** Names of the queues that hold a scheduler in Redis, listed or not. */
async function queuesWithSchedulers(): Promise<string[]> {
  const names: string[] = [];
  for await (const keys of getRedisConnection().scanStream({
    match: "bull:*:repeat",
  })) {
    for (const key of keys as string[]) names.push(key.split(":")[1]!);
  }
  return names;
}

/**
 * Makes Redis match `schedules` for the queues this process `owns`: removes
 * every other scheduler there, then upserts the listed ones. Worker only.
 */
export async function syncSchedules(
  schedules: readonly Schedule[],
  owns: (queue: string) => boolean,
): Promise<{ removed: string[] }> {
  const removed: string[] = [];
  const names = new Set([
    ...(await queuesWithSchedulers()),
    ...schedules.map((s) => s.queue),
  ]);
  for (const name of names) {
    if (name === QUEUE.INTEGRATION_SYNC || !owns(name)) continue;
    const queue = getWorkerQueue(name as QueueName);
    for (const { key } of await queue.getJobSchedulers()) {
      if (schedules.some((s) => s.queue === name && s.id === key)) continue;
      await queue.removeJobScheduler(key);
      removed.push(key);
    }
  }
  for (const s of schedules) {
    await getWorkerQueue(s.queue).upsertJobScheduler(s.id, s.repeat, {
      name: s.name ?? s.queue,
      data: s.data,
      opts: s.opts,
    });
  }
  return { removed };
}
