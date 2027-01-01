// Against a real Redis: the scan for schedulers relies on BullMQ's key names.
// Skipped unless REDIS_URL is reachable.

import { describe, it, expect, afterAll } from "vitest";
import IORedis from "ioredis";

const url = process.env.REDIS_URL;

async function reachable(): Promise<boolean> {
  if (!url) return false;
  const probe = new IORedis(url, {
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
    lazyConnect: true,
  });
  probe.on("error", () => undefined);
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const available = await reachable();

// A queue of its own, so other files on the same Redis are not touched.
const QUEUE_NAME = "schedules-test";

describe.skipIf(!available)("syncSchedules on a real Redis", () => {
  afterAll(async () => {
    if (!available) return;
    const queues = await import("../../lib/jobs/queues");
    for (const q of queues.getRegisteredQueues()) {
      await q.obliterate({ force: true });
      await q.close();
    }
    await queues.getRedisConnection().quit();
  });

  it("finds and removes a scheduler that is not listed", async () => {
    const queues = await import("../../lib/jobs/queues");
    const { syncSchedules } = await import("../../lib/jobs/schedules");
    const q = queues.getWorkerQueue(QUEUE_NAME as never);
    await q.upsertJobScheduler("stale", { every: 60_000 });

    const result = await syncSchedules([], (name) => name === QUEUE_NAME);

    expect(result.removed).toEqual(["stale"]);
    expect(await q.getJobSchedulers()).toEqual([]);
    expect(await q.getDelayedCount()).toBe(0);
  });
});
