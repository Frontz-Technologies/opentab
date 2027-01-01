import { describe, it, expect, vi, beforeEach } from "vitest";
import { QUEUE } from "../../lib/jobs/types";
import type { Schedule } from "../../lib/jobs/schedules";

// The first boot() imports worker.ts cold, which can pass the 5 s default when
// several test files run at once.
vi.setConfig({ testTimeout: 20_000 });

// Worker starts on import; every dependency is mocked, so this asserts wiring
// only: worker, one-at-a-time limit, boot reconcile.

const h = vi.hoisted(() => ({
  workers: [] as {
    name: string;
    handler: (job: unknown) => unknown;
    opts: unknown;
  }[],
  limit: vi.fn(),
  limitFetch: vi.fn(),
  runAsWorker: vi.fn(),
  sync: vi.fn(),
  reconcileJob: vi.fn(),
  drainJob: vi.fn(),
  order: [] as string[],
  sweep: vi.fn(),
  reconcile: vi.fn(),
  poll: vi.fn(),
  tickJob: vi.fn(),
  read: vi.fn(),
  process: vi.fn(),
  errors: [] as string[],
  infos: [] as string[],
  exits: [] as string[],
  flush: vi.fn(),
  purgeKeys: vi.fn(),
  purgeProposals: vi.fn(),
  expirePackages: vi.fn(),
  sweepFiles: vi.fn(),
}));

const ORG = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

vi.mock("dotenv", () => ({ config: vi.fn() }));
vi.mock("bullmq", () => ({
  UnrecoverableError: class UnrecoverableError extends Error {},
  Worker: vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    name: string,
    handler: (job: unknown) => unknown,
    opts: unknown,
  ) {
    h.order.push("worker");
    h.workers.push({ name, handler, opts });
    this.name = name;
    this.on = vi.fn();
    this.close = vi.fn();
  }),
}));
vi.mock("../../lib/jobs/queues", () => ({
  getRedisConnection: vi.fn(() => ({})),
  getRegisteredQueues: vi.fn(() => []),
  limitIntegrationSyncConcurrency: h.limit,
  limitDocumentFetchConcurrency: h.limitFetch,
  runAsWorker: h.runAsWorker,
}));
vi.mock("../../lib/jobs/schedules", async (original) => ({
  ...(await original<typeof import("../../lib/jobs/schedules")>()),
  syncSchedules: h.sync,
}));
vi.mock("../../lib/worker/outbox-drain", () => ({
  processOutboxDrain: h.drainJob,
}));
vi.mock("../../lib/worker/integration-reconcile", () => ({
  processIntegrationReconcile: h.reconcileJob,
}));
vi.mock("../../lib/worker/integration-schedulers", () => ({
  reconcileIntegrationSchedulers: h.reconcile,
}));
vi.mock("../../lib/worker/integration-sync", async (original) => ({
  ...(await original<typeof import("../../lib/worker/integration-sync")>()),
  processIntegrationSync: h.process,
}));
vi.mock("../../lib/worker/cleanup-temp-files", () => ({
  processCleanupTempFiles: vi.fn(),
}));
vi.mock("../../lib/worker/expire-packages", () => ({
  processExpirePackages: h.expirePackages,
}));
vi.mock("../../lib/worker/purge-idempotency-keys", () => ({
  processPurgeIdempotencyKeys: h.purgeKeys,
}));
vi.mock("../../lib/worker/purge-proposals", () => ({
  processPurgeProposals: h.purgeProposals,
}));
vi.mock("../../lib/worker/delete-stored-files", () => ({
  processDeleteStoredFiles: vi.fn(),
}));
vi.mock("../../lib/worker/sweep-files", () => ({
  processSweepFiles: h.sweepFiles,
}));
vi.mock("../../lib/worker/document-fetch", () => ({
  processDocumentFetch: h.sweep,
}));
vi.mock("../../lib/worker/backup", () => ({ processBackup: vi.fn() }));
vi.mock("../../lib/worker/process-source-record", () => ({
  processSourceRecord: h.read,
}));
vi.mock("../../lib/mailbox", () => ({
  processMailboxPoll: h.poll,
  processMailboxTick: h.tickJob,
}));
vi.mock("../../lib/worker/fx-prewarm-rates", () => ({
  processFxPrewarmRates: vi.fn(),
}));
vi.mock("../../lib/worker/fx-prune-cache", () => ({
  processFxPruneCache: vi.fn(),
}));
vi.mock("../../lib/logging/logger", () => ({
  createLogger: () => ({
    info: (msg: string) => h.infos.push(msg),
    warn: vi.fn(),
    error: (msg: string) => h.errors.push(msg),
  }),
}));
vi.mock("../../lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/logging")>()),
  flushRemote: h.flush,
}));
vi.mock("../../lib/sentry/before-send", () => ({ beforeSend: vi.fn() }));

async function boot() {
  vi.resetModules();
  h.workers.length = 0;
  h.errors.length = 0;
  h.infos.length = 0;
  await import("../../worker");
  // main() is async and not awaited by the module. Its last step before the
  // signal handlers is the "worker ready" line, so wait for that.
  await vi.waitFor(() => expect(h.infos).toContain("worker ready"), {
    timeout: 5_000,
  });
}

beforeEach(() => {
  h.limit.mockReset().mockResolvedValue(undefined);
  h.limitFetch.mockReset().mockResolvedValue(undefined);
  h.sweep.mockReset().mockResolvedValue({});
  h.reconcile.mockReset().mockResolvedValue({ scheduled: 0, removed: 0 });
  h.process.mockReset().mockResolvedValue({ status: "completed" });
  h.order.length = 0;
  h.runAsWorker.mockReset().mockImplementation(() => {
    h.order.push("runAsWorker");
  });
  h.sync.mockReset().mockImplementation(async () => {
    h.order.push("schedules");
    return { removed: [] };
  });
  h.reconcileJob.mockReset().mockResolvedValue({ scheduled: 0, removed: 0 });
  h.drainJob.mockReset().mockResolvedValue({ sent: 0, failed: 0, dead: 0 });
  h.poll.mockReset().mockResolvedValue({ status: "ok" });
  h.tickJob.mockReset().mockResolvedValue({ due: 0, queued: 0 });
  h.read.mockReset().mockResolvedValue({ status: "done" });
  h.purgeKeys.mockReset().mockResolvedValue({ deleted: 0 });
  h.purgeProposals.mockReset().mockResolvedValue({ deleted: 0 });
  h.expirePackages.mockReset().mockResolvedValue(undefined);
  h.sweepFiles.mockReset().mockResolvedValue({ removed: 0, expired: 0 });
  delete process.env.BACKUP_MODE;
  delete process.env.BACKUP_AGE_PUBLIC_KEY;
});

/** The ids the worker asked to have scheduled. */
const scheduled = () =>
  (h.sync.mock.calls[0]![0] as Schedule[]).map((s) => s.id);

/** Whether the worker claims the schedulers of a queue. */
const owns = (queue: string) =>
  (h.sync.mock.calls[0]![1] as (q: string) => boolean)(queue);

describe("worker wiring for the integration sync", () => {
  it("starts an integration-sync worker with a long lock that passes the job data to the processor", async () => {
    await boot();
    const w = h.workers.find((x) => x.name === "integration-sync");
    expect(w).toBeDefined();
    expect(w!.opts).toMatchObject({ lockDuration: 60_000 });
    const data = { orgId: ORG, kind: "mydata", trigger: "schedule" };
    await w!.handler({ data });
    expect(h.process).toHaveBeenCalledWith(data, expect.anything());
  });

  it("rejects a job without a kind or with an unknown trigger before the processor runs", async () => {
    await boot();
    const w = h.workers.find((x) => x.name === "integration-sync")!;
    for (const data of [
      { orgId: ORG, trigger: "schedule" },
      { orgId: ORG, kind: "mydata", trigger: "now" },
      { orgId: "x", kind: "mydata", trigger: "schedule" },
    ]) {
      await expect(w.handler({ data })).rejects.toThrow();
    }
    expect(h.process).not.toHaveBeenCalled();
  });

  it("limits the queue to one active job and reconciles schedulers at boot", async () => {
    await boot();
    expect(h.limit).toHaveBeenCalledTimes(1);
    expect(h.reconcile).toHaveBeenCalledTimes(1);
    expect(h.reconcile).toHaveBeenCalledWith({ refresh: true });
  });

  it("a failing reconcile is logged and does not keep the workers from starting", async () => {
    h.reconcile.mockRejectedValue(new Error("redis down"));
    await boot();
    expect(h.errors).toContain("integration scheduler setup failed");
    expect(h.workers.map((x) => x.name)).toContain("integration-sync");
  });
});

describe("worker wiring for waiting on Redis", () => {
  it("switches to worker mode before any queue, scheduler or worker exists", async () => {
    await boot();
    expect(h.runAsWorker).toHaveBeenCalledTimes(1);
    expect(h.order[0]).toBe("runAsWorker");
  });

  it("registers the 15 minute integration reconcile and runs it in a worker", async () => {
    await boot();
    expect(scheduled()).toContain("integration-reconcile");
    const w = h.workers.find((x) => x.name === "integration-reconcile");
    expect(w).toBeDefined();
    await w!.handler({ data: {} });
    expect(h.reconcileJob).toHaveBeenCalledTimes(1);
  });

  it("registers the outbox drain and runs it in a worker", async () => {
    await boot();
    expect(scheduled()).toContain("outbox-drain");
    const w = h.workers.find((x) => x.name === "outbox-drain");
    expect(w).toBeDefined();
    await w!.handler({ data: {} });
    expect(h.drainJob).toHaveBeenCalledTimes(1);
  });

  it("starts no reconcile in the backup-only worker", async () => {
    process.env.BACKUP_MODE = "combined";
    process.env.BACKUP_AGE_PUBLIC_KEY = "age1xxxxxxxx";
    await boot();
    expect(scheduled()).toEqual(["nightly-backup"]);
    expect(h.workers.map((x) => x.name)).not.toContain("integration-reconcile");
  });
});

describe("worker wiring for the mailbox jobs", () => {
  it("registers the tick and starts the tick, poll and read workers", async () => {
    await boot();
    expect(scheduled()).toContain("mailbox-poll-tick");
    expect(h.workers.map((x) => x.name)).toEqual(
      expect.arrayContaining([
        "mailbox-poll-tick",
        "mailbox-poll",
        "process-source-record",
      ]),
    );
  });

  it("polls three mailboxes at once and reads two files at once, ten a minute", async () => {
    await boot();
    const poll = h.workers.find((x) => x.name === "mailbox-poll")!;
    expect(poll.opts).toMatchObject({ concurrency: 3 });
    await poll.handler({ data: { orgId: ORG } });
    expect(h.poll).toHaveBeenCalledWith({ orgId: ORG }, expect.any(Function));
    const read = h.workers.find((x) => x.name === "process-source-record")!;
    expect(read.opts).toMatchObject({
      concurrency: 2,
      limiter: { max: 10, duration: 60_000 },
    });
  });

  it("marks only the last try of a read job as final", async () => {
    await boot();
    const read = h.workers.find((x) => x.name === "process-source-record")!;
    const data = { orgId: ORG, inboxItemId: "i" };
    await read.handler({ data, attemptsMade: 0, opts: { attempts: 3 } });
    await read.handler({ data, attemptsMade: 2, opts: { attempts: 3 } });
    expect(h.read.mock.calls.map((c) => c[1])).toEqual([
      { inOrg: expect.any(Function), finalAttempt: false },
      { inOrg: expect.any(Function), finalAttempt: true },
    ]);
  });

  it("starts none of them in the backup-only worker", async () => {
    process.env.BACKUP_MODE = "combined";
    process.env.BACKUP_AGE_PUBLIC_KEY = "age1xxxxxxxx";
    await boot();
    expect(scheduled()).not.toContain("mailbox-poll-tick");
    expect(h.workers.map((x) => x.name)).not.toContain("mailbox-poll");
  });
});

describe("worker wiring for the PDF sweep", () => {
  it("starts a document-fetch worker, limited to one active job", async () => {
    await boot();
    const w = h.workers.find((x) => x.name === "document-fetch");
    expect(w).toBeDefined();
    expect(w!.opts).toMatchObject({ lockDuration: 60_000 });
    await w!.handler({ data: {} });
    expect(h.sweep).toHaveBeenCalledTimes(1);
    expect(h.limitFetch).toHaveBeenCalledTimes(1);
  });
});

describe("worker wiring for the daily clean-up", () => {
  it("purges idempotency keys in the clean-up job", async () => {
    await boot();
    const w = h.workers.find((x) => x.name === "cleanup-temp-files");
    expect(w).toBeDefined();
    await w!.handler({ data: {} });
    expect(h.purgeKeys).toHaveBeenCalledTimes(1);
    expect(h.purgeProposals).toHaveBeenCalledTimes(1);
  });

  it("still purges when an earlier step fails, and the job fails", async () => {
    h.expirePackages.mockRejectedValue(new Error("boom"));
    await boot();
    const w = h.workers.find((x) => x.name === "cleanup-temp-files")!;
    await expect(w.handler({ data: {} })).rejects.toThrow("boom");
    expect(h.purgeKeys).toHaveBeenCalledTimes(1);
    expect(h.purgeProposals).toHaveBeenCalledTimes(1);
  });
});

describe("worker exit flushes the remote log sink first", () => {
  beforeEach(() => {
    h.exits.length = 0;
    h.flush.mockReset().mockImplementation(async () => {
      h.exits.push("flush");
      return true;
    });
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      h.exits.push(`exit ${code}`);
    }) as never);
  });

  it("flushes between the fatal log line and exit 1", async () => {
    process.env.BACKUP_MODE = "bogus";
    vi.resetModules();
    h.errors.length = 0;
    await import("../../worker");
    await vi.waitFor(() => expect(h.exits).toContain("exit 1"), {
      timeout: 5_000,
    });
    expect(h.errors).toContain("worker fatal");
    expect(h.exits).toEqual(["flush", "exit 1"]);
  });

  it("flushes before exit 0 on SIGTERM", async () => {
    const before = process.listeners("SIGTERM");
    await boot();
    const handler = process
      .listeners("SIGTERM")
      .find((l) => !before.includes(l)) as () => Promise<void>;
    await handler();
    expect(h.exits).toEqual(["flush", "exit 0"]);
    process.removeListener("SIGTERM", handler);
  });
});

describe("worker wiring for the file sweep", () => {
  it("schedules sweep-files and consumes it", async () => {
    await boot();
    expect(scheduled()).toContain("sweep-files-daily");
    await h.workers
      .find((x) => x.name === "sweep-files")!
      .handler({ data: {} });
    expect(h.sweepFiles).toHaveBeenCalledTimes(1);
  });
});

describe("worker wiring for the schedules", () => {
  it("schedules everything but the backup when there is no age recipient", async () => {
    await boot();
    expect(scheduled()).toHaveLength(8);
    expect(scheduled()).not.toContain("nightly-backup");
    expect(owns("backup")).toBe(true);
  });

  it("schedules the backup when there is an age recipient", async () => {
    process.env.BACKUP_AGE_PUBLIC_KEY = "age1xxxxxxxx";
    await boot();
    expect(scheduled()).toContain("nightly-backup");
    expect(scheduled()).toHaveLength(9);
  });

  it("leaves the backup schedule to the dedicated runner when disabled", async () => {
    process.env.BACKUP_MODE = "disabled";
    await boot();
    expect(owns("backup")).toBe(false);
    expect(owns("outbox-drain")).toBe(true);
  });

  it("claims the backup queue alone as the combined runner", async () => {
    process.env.BACKUP_MODE = "combined";
    process.env.BACKUP_AGE_PUBLIC_KEY = "age1xxxxxxxx";
    await boot();
    expect(owns("backup")).toBe(true);
    expect(owns("outbox-drain")).toBe(false);
  });
});

describe("worker wiring for every queue", () => {
  it("consumes every queue of QUEUE", async () => {
    process.env.BACKUP_AGE_PUBLIC_KEY = "age1xxxxxxxx";
    await boot();
    const names = h.workers.map((x) => x.name).sort();
    expect(names).toEqual(Object.values(QUEUE).sort());
  });
});
