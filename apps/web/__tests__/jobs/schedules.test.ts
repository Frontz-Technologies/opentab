import { describe, it, expect, vi, beforeEach } from "vitest";
import { SCHEDULES, syncSchedules } from "../../lib/jobs/schedules";

const h = vi.hoisted(() => ({
  stored: {} as Record<string, string[]>,
  calls: [] as unknown[][],
}));

vi.mock("../../lib/jobs/queues", () => ({
  getWorkerQueue: (name: string) => ({
    getJobSchedulers: async () =>
      (h.stored[name] ?? []).map((key) => ({ key })),
    removeJobScheduler: async (key: string) => {
      h.calls.push(["remove", name, key]);
    },
    upsertJobScheduler: async (...args: unknown[]) => {
      h.calls.push(["upsert", name, ...args]);
    },
  }),
}));

beforeEach(() => {
  h.stored = {};
  h.calls = [];
});

const hours = (n: number) => n * 60 * 60 * 1000;
const fx = { attempts: 3, backoff: { type: "exponential", delay: 60_000 } };
const frequent = (count: number) => ({
  attempts: 1,
  removeOnComplete: { age: 3600, count: 20 },
  removeOnFail: { age: 86_400, count },
});

// id, queue, job name, repeat, data, job options
const EXPECTED = [
  ["nightly-backup", "backup", "nightly", { pattern: "0 0 * * *" }, {}],
  [
    "cleanup-temp-files-daily",
    "cleanup-temp-files",
    "cleanup-temp-files",
    { every: hours(24) },
    { ageHours: 24 },
  ],
  [
    "fx-prewarm-rates-daily",
    "fx-prewarm-rates",
    "fx-prewarm-rates",
    { pattern: "0 17 * * *", tz: "UTC" },
    {},
    fx,
  ],
  [
    "fx-prune-cache-weekly",
    "fx-prune-cache",
    "fx-prune-cache",
    { pattern: "0 3 * * 0", tz: "UTC" },
    { olderThanDays: 90 },
    fx,
  ],
  [
    "mailbox-poll-tick",
    "mailbox-poll-tick",
    "mailbox-poll-tick",
    { every: 600_000 },
    {},
    frequent(100),
  ],
  [
    "integration-reconcile",
    "integration-reconcile",
    "integration-reconcile",
    { every: 900_000 },
    {},
    frequent(100),
  ],
  [
    "outbox-drain",
    "outbox-drain",
    "outbox-drain",
    { every: 60_000 },
    {},
    frequent(100),
  ],
  [
    "document-fetch-sweep",
    "document-fetch",
    "document-fetch",
    { every: 300_000 },
    {},
    frequent(50),
  ],
  [
    "sweep-files-daily",
    "sweep-files",
    "sweep-files",
    { pattern: "0 2 * * *", tz: "UTC" },
    {},
  ],
] as const;

describe("syncSchedules", () => {
  it("upserts every schedule with its interval, id and options", async () => {
    await syncSchedules(SCHEDULES, () => true);
    expect(h.calls).toStrictEqual(
      EXPECTED.map(([id, queue, name, repeat, data, opts]) => [
        "upsert",
        queue,
        id,
        repeat,
        { name, data, opts },
      ]),
    );
  });

  it("removes a scheduler that left the list, also from a queue with none left", async () => {
    h.stored = {
      "outbox-drain": ["outbox-drain", "old-id"],
      "send-document": ["x"],
    };
    const result = await syncSchedules(SCHEDULES, () => true);
    expect(result.removed).toEqual(["old-id", "x"]);
    expect(h.calls.filter((c) => c[0] === "remove")).toEqual([
      ["remove", "outbox-drain", "old-id"],
      ["remove", "send-document", "x"],
    ]);
  });

  it("keeps a scheduler on a queue that is not ours", async () => {
    h.stored = { "another-app": ["their-nightly"] };
    const result = await syncSchedules(SCHEDULES, () => true);
    expect(result.removed).toEqual([]);
    expect(h.calls.filter((c) => c[0] === "remove")).toEqual([]);
  });

  it("leaves the per-credential sync schedulers and queues it does not own", async () => {
    h.stored = { "integration-sync": ["sync-a"], backup: ["nightly-backup"] };
    const result = await syncSchedules([], (q) => q !== "backup");
    expect(result.removed).toEqual([]);
    expect(h.calls).toEqual([]);
  });
});
