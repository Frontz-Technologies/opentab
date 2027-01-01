// Runs the mailbox queue helpers against a real Redis: deduplication and the
// one-tick scheduler live in BullMQ. Skipped unless REDIS_URL is reachable.

import { describe, it, expect, afterAll } from "vitest";
import { Worker } from "bullmq";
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

const ORG = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "44444444-4444-4444-8444-444444444444";

describe.skipIf(!available)("mailbox queues on a real Redis", () => {
  let queues: typeof import("../../lib/jobs/queues");

  async function load() {
    queues ??= await import("../../lib/jobs/queues");
    const { QUEUE } = await import("../../lib/jobs/types");
    return { queues, QUEUE };
  }

  async function clean() {
    const { queues } = await load();
    for (const q of queues.getRegisteredQueues()) {
      await q.obliterate({ force: true });
    }
  }

  afterAll(async () => {
    if (!available) return;
    await clean();
    const { queues } = await load();
    for (const q of queues.getRegisteredQueues()) await q.close();
    await queues.getRedisConnection().quit();
  });

  it("drops a second poll while one waits", async () => {
    const { queues, QUEUE } = await load();
    await clean();
    await queues.enqueueMailboxPoll(ORG, ACCOUNT);
    await queues.enqueueMailboxPoll(ORG, ACCOUNT);
    const q = queues
      .getRegisteredQueues()
      .find((x) => x.name === QUEUE.MAILBOX_POLL)!;
    expect(await q.getWaitingCount()).toBe(1);
    await clean();
  });

  it("drops a second poll while one runs, and accepts one after the run failed for good", async () => {
    const { queues, QUEUE } = await load();
    await clean();
    const q = () =>
      queues.getRegisteredQueues().find((x) => x.name === QUEUE.MAILBOX_POLL)!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const worker = new Worker(
      QUEUE.MAILBOX_POLL,
      async () => {
        started();
        await gate;
        throw new Error("run failed");
      },
      { connection: queues.getRedisConnection() },
    );
    const failed = new Promise<void>((resolve) => {
      worker.on("failed", () => resolve());
    });
    try {
      await queues.enqueueMailboxPoll(ORG, ACCOUNT);
      await running;
      await queues.enqueueMailboxPoll(ORG, ACCOUNT);
      expect(await q().getWaitingCount()).toBe(0);
      expect(await q().getActiveCount()).toBe(1);
      release();
      await failed;
    } finally {
      await worker.close();
    }
    await queues.enqueueMailboxPoll(ORG, ACCOUNT);
    expect(await q().getWaitingCount()).toBe(1);
    await clean();
  });

  it("keeps one tick scheduler however often it is registered", async () => {
    const { queues, QUEUE } = await load();
    await clean();
    const { SCHEDULES, syncSchedules } =
      await import("../../lib/jobs/schedules");
    const ticks = SCHEDULES.filter((s) => s.queue === QUEUE.MAILBOX_POLL_TICK);
    await syncSchedules(ticks, (name) => name === QUEUE.MAILBOX_POLL_TICK);
    await syncSchedules(ticks, (name) => name === QUEUE.MAILBOX_POLL_TICK);
    const q = queues
      .getRegisteredQueues()
      .find((x) => x.name === QUEUE.MAILBOX_POLL_TICK)!;
    const schedulers = await q.getJobSchedulers();
    expect(schedulers.map((s) => s.key)).toEqual(["mailbox-poll-tick"]);
    expect(schedulers[0]!.every).toBe(600_000);
    await clean();
  });
});
