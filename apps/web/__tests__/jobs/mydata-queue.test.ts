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

describe("myDATA sync queue helpers", () => {
  it("upserts one scheduler per org every 4 hours, with an id free of ':'", async () => {
    const { scheduleMydataSync, mydataSchedulerId } =
      await import("../../lib/jobs/queues");
    await scheduleMydataSync(ORG);
    expect(mydataSchedulerId(ORG)).not.toContain(":");
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      mydataSchedulerId(ORG),
      { every: 4 * 60 * 60 * 1000 },
      expect.objectContaining({
        name: "mydata-sync",
        data: { orgId: ORG, trigger: "schedule" },
        opts: expect.objectContaining({ attempts: 3 }),
      }),
    );
  });

  it("removes only that org's scheduler", async () => {
    const { unscheduleMydataSync, mydataSchedulerId } =
      await import("../../lib/jobs/queues");
    await unscheduleMydataSync(ORG);
    expect(q.removeJobScheduler).toHaveBeenCalledWith(mydataSchedulerId(ORG));
  });

  it("lists only myDATA scheduler ids as org ids", async () => {
    const { listMydataScheduledOrgIds, mydataSchedulerId } =
      await import("../../lib/jobs/queues");
    q.getJobSchedulers.mockResolvedValue([
      { key: mydataSchedulerId(ORG) },
      { key: "something-else" },
    ]);
    await expect(listMydataScheduledOrgIds()).resolves.toEqual([ORG]);
  });

  it("deduplicates a manual add per org, but not the follow-up", async () => {
    const { enqueueMydataSync, mydataSchedulerId } =
      await import("../../lib/jobs/queues");
    await enqueueMydataSync(ORG, "manual");
    expect(q.add.mock.calls[0]![2]).toMatchObject({
      deduplication: { id: mydataSchedulerId(ORG) },
    });
    expect(q.add.mock.calls[0]![2].deduplication.ttl).toBeUndefined();
    await enqueueMydataSync(ORG, "continue", { delay: 60_000 });
    expect(q.add.mock.calls[1]![2].deduplication).toBeUndefined();
    expect(q.add.mock.calls[1]![2].delay).toBe(60_000);
  });

  it("limits the queue to one active job", async () => {
    const { limitMydataSyncConcurrency } =
      await import("../../lib/jobs/queues");
    await limitMydataSyncConcurrency();
    expect(q.setGlobalConcurrency).toHaveBeenCalledWith(1);
  });
});
