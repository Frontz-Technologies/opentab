// Integration tests for the integration sync queue helpers against real Redis.
// Skipped unless REDIS_URL is reachable; dedup and locking live in BullMQ.

import { describe, it, expect, afterAll, vi } from "vitest";
import { Queue, Worker } from "bullmq";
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

const ORGS = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
];

describe.skipIf(!available)("integration sync queue on a real Redis", () => {
  let queues: typeof import("../../lib/jobs/queues");

  async function load() {
    queues ??= await import("../../lib/jobs/queues");
    const { QUEUE } = await import("../../lib/jobs/types");
    return { queues, name: QUEUE.INTEGRATION_SYNC };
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

  it("drops a second manual add while one is waiting, and keeps one scheduler per kind and org", async () => {
    const { queues, name } = await load();
    await clean();
    await queues.enqueueIntegrationSync("mydata", ORGS[0]!, "manual");
    await queues.enqueueIntegrationSync("mydata", ORGS[0]!, "manual");
    const q = queues.getRegisteredQueues().find((x) => x.name === name)!;
    expect(await q.getWaitingCount()).toBe(1);

    const every = 4 * 60 * 60 * 1000;
    await queues.scheduleIntegrationSync("mydata", ORGS[0]!, every);
    await queues.scheduleIntegrationSync("mydata", ORGS[0]!, every);
    await queues.scheduleIntegrationSync("mydata", ORGS[1]!, every);
    await queues.scheduleIntegrationSync("zz-sync", ORGS[0]!, every);
    const key = (s: { kind: string; orgId: string }) => `${s.kind}|${s.orgId}`;
    expect((await queues.listIntegrationSchedulers()).map(key).sort()).toEqual(
      [`mydata|${ORGS[0]}`, `mydata|${ORGS[1]}`, `zz-sync|${ORGS[0]}`].sort(),
    );
    await queues.unscheduleIntegrationSync("mydata", ORGS[0]!);
    expect((await queues.listIntegrationSchedulers()).map(key).sort()).toEqual(
      [`mydata|${ORGS[1]}`, `zz-sync|${ORGS[0]}`].sort(),
    );
    await clean();
  });

  it("swaps old myDATA schedulers for new ones on the first reconcile, none lost and none doubled", async () => {
    const { queues } = await load();
    await clean();
    // The scheduler ids and queue names an earlier release left in Redis.
    const oldSync = new Queue("mydata-sync", {
      connection: queues.getRedisConnection(),
    });
    const oldReconcile = new Queue("mydata-reconcile", {
      connection: queues.getRedisConnection(),
    });
    try {
      for (const org of ORGS.slice(0, 2)) {
        await oldSync.upsertJobScheduler(
          `mydata-sync-${org}`,
          { every: 4 * 60 * 60 * 1000 },
          { name: "mydata-sync", data: { orgId: org, trigger: "schedule" } },
        );
      }
      await oldReconcile.upsertJobScheduler(
        "mydata-reconcile",
        { every: 15 * 60 * 1000 },
        { name: "mydata-reconcile", data: {} },
      );
      vi.doMock("@/lib/tenancy/system", () => ({
        system: {
          activeIntegrationCredentials: async () =>
            ORGS.slice(0, 2).map((orgId) => ({
              orgId,
              countryCode: "GR",
              kind: "mydata",
            })),
        },
      }));
      vi.doMock("@/lib/country", () => ({
        syncIntegration: () => ({ sync: { everyMs: 4 * 60 * 60 * 1000 } }),
      }));
      const { reconcileIntegrationSchedulers } =
        await import("../../lib/jobs/integration-schedulers");

      await reconcileIntegrationSchedulers({ refresh: true });
      await reconcileIntegrationSchedulers({ refresh: true });

      const now = await queues.listIntegrationSchedulers();
      expect(now.map((s) => s.orgId).sort()).toEqual(
        ORGS.slice(0, 2).slice().sort(),
      );
      expect(await queues.listLegacyMydataSchedulerOrgIds()).toEqual([]);
      expect(await oldReconcile.getJobSchedulers()).toEqual([]);
    } finally {
      await oldSync.obliterate({ force: true });
      await oldReconcile.obliterate({ force: true });
      await oldSync.close();
      await oldReconcile.close();
      vi.doUnmock("@/lib/tenancy/system");
      vi.doUnmock("@/lib/country");
    }
    await clean();
  });

  it("queues the follow-up run with a delay and no deduplication", async () => {
    const { queues, name } = await load();
    await clean();
    await queues.enqueueIntegrationSync("mydata", ORGS[0]!, "manual");
    await queues.enqueueIntegrationSync("mydata", ORGS[0]!, "continue", {
      delay: 60_000,
    });
    const q = queues.getRegisteredQueues().find((x) => x.name === name)!;
    expect(await q.getDelayedCount()).toBe(1);
    expect(await q.getWaitingCount()).toBe(1);
    await clean();
  });

  it("runs one job at a time across a worker with room for more", async () => {
    const { queues, name } = await load();
    await clean();
    await queues.limitIntegrationSyncConcurrency();
    let active = 0;
    let maxActive = 0;
    let done = 0;
    let resolveAll!: () => void;
    const finished = new Promise<void>((resolve) => {
      resolveAll = resolve;
    });
    // Each job holds until the test lets it go, so any job that started beside
    // another one shows up in maxActive: the overlap is by construction.
    const held: Array<() => void> = [];
    const worker = new Worker(
      name,
      async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>((release) => held.push(release));
        active--;
        if (++done === ORGS.length) resolveAll();
      },
      { connection: queues.getRedisConnection(), concurrency: 5 },
    );
    try {
      for (const org of ORGS)
        await queues.enqueueIntegrationSync("mydata", org, "manual");
      const queue = queues.getRegisteredQueues().find((q) => q.name === name)!;
      await vi.waitFor(
        async () =>
          expect(await queue.getJobCounts("active", "waiting")).toMatchObject({
            active: 1,
            waiting: ORGS.length - 1,
          }),
        { timeout: 5_000 },
      );
      for (let i = 0; i < ORGS.length; i++) {
        await vi.waitFor(() => expect(held.length).toBeGreaterThan(0), {
          timeout: 5_000,
        });
        held.shift()!();
      }
      await finished;
      expect(maxActive).toBe(1);
    } finally {
      // A failed wait must not leave a job held: worker.close() waits for it.
      const releaseAll = setInterval(
        () => held.splice(0).forEach((r) => r()),
        50,
      );
      try {
        await worker.close();
      } finally {
        clearInterval(releaseAll);
      }
    }
    await clean();
  }, 30_000);
});
