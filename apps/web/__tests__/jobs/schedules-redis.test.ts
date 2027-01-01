// Against a real Redis: which schedulers go and which stay is BullMQ state.
// Skipped unless REDIS_URL is reachable.

import { describe, it, expect, afterAll } from "vitest";
import IORedis from "ioredis";
import { Queue } from "bullmq";
import { QUEUE } from "../../lib/jobs/types";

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

// A queue no other test file schedules on, on the same Redis.
const OWNED = QUEUE.SEND_DOCUMENT;

describe.skipIf(!available)("syncSchedules on a real Redis", () => {
  const closers: (() => Promise<unknown>)[] = [];

  afterAll(async () => {
    for (const close of closers) await close();
  });

  it("removes an unlisted scheduler of its own and keeps a foreign one", async () => {
    const queues = await import("../../lib/jobs/queues");
    const { syncSchedules } = await import("../../lib/jobs/schedules");
    const mine = queues.getWorkerQueue(OWNED);
    const theirs = new Queue("another-app", {
      connection: queues.getRedisConnection(),
    });
    closers.push(
      () => mine.obliterate({ force: true }),
      () => theirs.obliterate({ force: true }),
      () => theirs.close(),
      () => mine.close(),
      () => queues.getRedisConnection().quit(),
    );
    await mine.upsertJobScheduler("stale", { every: 60_000 });
    await theirs.upsertJobScheduler("theirs", { every: 60_000 });

    const result = await syncSchedules([], (name) => name === OWNED);

    expect(result.removed).toEqual(["stale"]);
    expect(await mine.getDelayedCount()).toBe(0);
    expect((await theirs.getJobSchedulers()).map((s) => s.key)).toEqual([
      "theirs",
    ]);
  });
});
