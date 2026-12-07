import { describe, it, expect, vi, beforeEach } from "vitest";

// The worker entry starts on import. Everything it talks to is replaced, so
// this checks only the wiring of the myDATA sync: its worker, the one-at-a-time
// limit, and the scheduler reconcile at boot.

const h = vi.hoisted(() => ({
  workers: [] as {
    name: string;
    handler: (job: unknown) => unknown;
    opts: unknown;
  }[],
  limit: vi.fn(),
  limitFetch: vi.fn(),
  sweep: vi.fn(),
  reconcile: vi.fn(),
  process: vi.fn(),
  errors: [] as string[],
}));

vi.mock("dotenv", () => ({ config: vi.fn() }));
vi.mock("bullmq", () => ({
  Worker: vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    name: string,
    handler: (job: unknown) => unknown,
    opts: unknown,
  ) {
    h.workers.push({ name, handler, opts });
    this.name = name;
    this.on = vi.fn();
    this.close = vi.fn();
  }),
  Queue: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.add = vi.fn();
    this.close = vi.fn();
  }),
}));
vi.mock("../../lib/jobs/queues", () => ({
  getRedisConnection: vi.fn(() => ({})),
  getRegisteredQueues: vi.fn(() => []),
  limitMydataSyncConcurrency: h.limit,
  limitDocumentFetchConcurrency: h.limitFetch,
}));
vi.mock("../../lib/jobs/mydata-schedulers", () => ({
  reconcileMydataSchedulers: h.reconcile,
}));
vi.mock(
  "../../lib/country/providers/gr/integrations/mydata/inbound/job",
  () => ({ processMydataSync: h.process }),
);
vi.mock("../../lib/jobs/processors/cleanup-temp-files", () => ({
  processCleanupTempFiles: vi.fn(),
}));
vi.mock("../../lib/jobs/processors/delete-expense-files", () => ({
  processDeleteExpenseFiles: vi.fn(),
}));
vi.mock("../../lib/jobs/processors/document-fetch", () => ({
  processDocumentFetch: h.sweep,
}));
vi.mock("../../lib/jobs/processors/backup", () => ({ processBackup: vi.fn() }));
vi.mock("../../lib/jobs/processors/fx-prewarm-rates", () => ({
  processFxPrewarmRates: vi.fn(),
}));
vi.mock("../../lib/jobs/processors/fx-prune-cache", () => ({
  processFxPruneCache: vi.fn(),
}));
vi.mock("../../lib/logging/logger", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: (msg: string) => h.errors.push(msg),
  }),
}));
vi.mock("../../lib/sentry/before-send", () => ({ beforeSend: vi.fn() }));

async function boot() {
  vi.resetModules();
  h.workers.length = 0;
  h.errors.length = 0;
  await import("../../worker");
  // main() is async and not awaited by the module.
  await vi.waitFor(() => expect(h.workers.length).toBeGreaterThan(0));
  await new Promise((r) => setTimeout(r, 10));
}

beforeEach(() => {
  h.limit.mockReset().mockResolvedValue(undefined);
  h.limitFetch.mockReset().mockResolvedValue(undefined);
  h.sweep.mockReset().mockResolvedValue({});
  h.reconcile.mockReset().mockResolvedValue({ scheduled: 0, removed: 0 });
  h.process.mockReset().mockResolvedValue({ status: "completed" });
  delete process.env.BACKUP_MODE;
  delete process.env.BACKUP_AGE_PUBLIC_KEY;
});

describe("worker wiring for the myDATA sync", () => {
  it("starts a mydata-sync worker with a long lock that passes the job data to the processor", async () => {
    await boot();
    const w = h.workers.find((x) => x.name === "mydata-sync");
    expect(w).toBeDefined();
    expect(w!.opts).toMatchObject({ lockDuration: 60_000 });
    await w!.handler({ data: { orgId: "o", trigger: "schedule" } });
    expect(h.process).toHaveBeenCalledWith({ orgId: "o", trigger: "schedule" });
  });

  it("limits the queue to one active job and reconciles schedulers at boot", async () => {
    await boot();
    expect(h.limit).toHaveBeenCalledTimes(1);
    expect(h.reconcile).toHaveBeenCalledTimes(1);
  });

  it("a failing reconcile is logged and does not keep the workers from starting", async () => {
    h.reconcile.mockRejectedValue(new Error("redis down"));
    await boot();
    expect(h.errors).toContain("mydata scheduler setup failed");
    expect(h.workers.map((x) => x.name)).toContain("mydata-sync");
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
