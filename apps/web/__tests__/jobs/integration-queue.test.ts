import { describe, it, expect, vi, beforeEach } from "vitest";

const q = vi.hoisted(() => ({
  add: vi.fn(),
  upsertJobScheduler: vi.fn().mockResolvedValue(undefined),
  removeJobScheduler: vi.fn().mockResolvedValue(true),
  getJobSchedulers: vi.fn(),
  setGlobalConcurrency: vi.fn().mockResolvedValue(undefined),
  on: vi.fn(),
  waitUntilReady: vi.fn().mockResolvedValue(undefined),
  close: vi.fn().mockResolvedValue(undefined),
}));

// A connection that is already ready, so the producer path does not wait.
vi.mock("ioredis", () => ({
  default: vi.fn().mockImplementation(function () {
    return { status: "ready", on: vi.fn(), once: vi.fn() };
  }),
}));
vi.mock("bullmq", () => ({
  Queue: vi.fn().mockImplementation(function () {
    return q;
  }),
}));

const ORG = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.resetModules();
  process.env.REDIS_URL = "redis://localhost:6379";
  q.add.mockReset().mockResolvedValue({ id: "job-1" });
  q.upsertJobScheduler.mockClear();
  q.removeJobScheduler.mockClear();
  q.setGlobalConcurrency.mockClear();
});

describe("integration sync queue helpers", () => {
  it("upserts one scheduler per kind and org with the declared interval, and an id free of ':'", async () => {
    const { scheduleIntegrationSync, integrationSchedulerId } =
      await import("../../lib/jobs/queues");
    await scheduleIntegrationSync("mydata", ORG, 4 * 60 * 60 * 1000);
    expect(integrationSchedulerId("mydata", ORG)).not.toContain(":");
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      integrationSchedulerId("mydata", ORG),
      { every: 4 * 60 * 60 * 1000 },
      expect.objectContaining({
        name: "integration-sync",
        data: { orgId: ORG, kind: "mydata", trigger: "schedule" },
        opts: expect.objectContaining({ attempts: 3 }),
      }),
    );
  });

  it("refuses a kind that would break the scheduler id", async () => {
    const { integrationSchedulerId } = await import("../../lib/jobs/queues");
    expect(() => integrationSchedulerId("a:b", ORG)).toThrow(/kind/);
    expect(() => integrationSchedulerId("A", ORG)).toThrow(/kind/);
  });

  it("gives two kinds of one org two ids", async () => {
    const { integrationSchedulerId } = await import("../../lib/jobs/queues");
    expect(integrationSchedulerId("mydata", ORG)).not.toBe(
      integrationSchedulerId("zz-sync", ORG),
    );
  });

  it("removes only that kind's scheduler of that org", async () => {
    const { unscheduleIntegrationSync, integrationSchedulerId } =
      await import("../../lib/jobs/queues");
    await unscheduleIntegrationSync("mydata", ORG);
    expect(q.removeJobScheduler).toHaveBeenCalledWith(
      integrationSchedulerId("mydata", ORG),
    );
  });

  it("lists the integration schedulers as kind, org and interval, and nothing else", async () => {
    const { listIntegrationSchedulers, integrationSchedulerId } =
      await import("../../lib/jobs/queues");
    q.getJobSchedulers.mockResolvedValue([
      { key: integrationSchedulerId("mydata", ORG), every: 14_400_000 },
      { key: integrationSchedulerId("zz-sync", ORG) },
      { key: "something-else" },
      { key: `sync-mydata-not-an-org` },
    ]);
    await expect(listIntegrationSchedulers()).resolves.toEqual([
      { kind: "mydata", orgId: ORG, everyMs: 14_400_000 },
      { kind: "zz-sync", orgId: ORG, everyMs: undefined },
    ]);
  });

  it("reads the old myDATA scheduler ids from the old queue only", async () => {
    const { listLegacyMydataSchedulerOrgIds } =
      await import("../../lib/jobs/queues");
    q.getJobSchedulers.mockResolvedValue([
      { key: `mydata-sync-${ORG}` },
      { key: "something-else" },
    ]);
    await expect(listLegacyMydataSchedulerOrgIds()).resolves.toEqual([ORG]);
    const { Queue } = await import("bullmq");
    expect(Queue).toHaveBeenCalledWith("mydata-sync", expect.anything());
  });

  it("removes an old scheduler by its old id", async () => {
    const { removeLegacyMydataScheduler, removeLegacyMydataReconcile } =
      await import("../../lib/jobs/queues");
    await removeLegacyMydataScheduler(ORG);
    expect(q.removeJobScheduler).toHaveBeenCalledWith(`mydata-sync-${ORG}`);
    await removeLegacyMydataReconcile();
    expect(q.removeJobScheduler).toHaveBeenCalledWith("mydata-reconcile");
  });

  it("deduplicates a manual add per kind and org, but not the follow-up", async () => {
    const { enqueueIntegrationSync, integrationSchedulerId } =
      await import("../../lib/jobs/queues");
    await enqueueIntegrationSync("mydata", ORG, "manual");
    expect(q.add.mock.calls[0]![1]).toEqual({
      orgId: ORG,
      kind: "mydata",
      trigger: "manual",
    });
    expect(q.add.mock.calls[0]![2]).toMatchObject({
      deduplication: { id: integrationSchedulerId("mydata", ORG) },
    });
    expect(q.add.mock.calls[0]![2].deduplication.ttl).toBeUndefined();
    await enqueueIntegrationSync("mydata", ORG, "continue", { delay: 60_000 });
    expect(q.add.mock.calls[1]![2].deduplication).toBeUndefined();
    expect(q.add.mock.calls[1]![2].delay).toBe(60_000);
  });

  it("limits the queue to one active job", async () => {
    const { limitIntegrationSyncConcurrency } =
      await import("../../lib/jobs/queues");
    await limitIntegrationSyncConcurrency();
    expect(q.setGlobalConcurrency).toHaveBeenCalledWith(1);
  });
});
