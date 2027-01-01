import { beforeEach, describe, expect, it, vi } from "vitest";

// Redis is a Map: scheduler ids per queue, as BullMQ keeps them.
const h = vi.hoisted(() => {
  return {
    redis: {
      sync: new Map<string, number>(),
      failOn: new Set<string>(),
    },
    rows: [] as { orgId: string; countryCode: string; kind: string }[],
    scheduled: [] as string[],
    warn: vi.fn(),
    info: vi.fn(),
  };
});

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: h.info, warn: h.warn, error: vi.fn() }),
}));
vi.mock("@/lib/tenancy/system", () => ({
  system: {
    activeIntegrationCredentials: async (orgId?: string) =>
      h.rows.filter((r) => orgId === undefined || r.orgId === orgId),
  },
}));
vi.mock("@/lib/country", () => ({
  syncIntegration: (country: string, kind: string) =>
    country === "GR" && kind === "mydata"
      ? { kind, sync: { everyMs: 4 * 3_600_000 } }
      : country === "ZZ" && kind === "zz-sync"
        ? { kind, sync: { everyMs: 600_000 } }
        : undefined,
}));
vi.mock("../../lib/jobs/queues", () => ({
  listIntegrationSchedulers: async () =>
    [...h.redis.sync.keys()].map((k) => {
      const [kind, orgId] = k.split("|");
      return { kind: kind!, orgId: orgId!, everyMs: h.redis.sync.get(k) };
    }),
  scheduleIntegrationSync: async (
    kind: string,
    orgId: string,
    everyMs: number,
  ) => {
    if (h.redis.failOn.has(orgId)) throw new Error("redis");
    h.scheduled.push(`${kind}|${orgId}`);
    h.redis.sync.set(`${kind}|${orgId}`, everyMs);
  },
  unscheduleIntegrationSync: async (kind: string, orgId: string) => {
    h.redis.sync.delete(`${kind}|${orgId}`);
  },
}));

import { reconcileIntegrationSchedulers } from "../../lib/worker/integration-schedulers";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const STRAY = "99999999-9999-4999-8999-999999999999";
const row = (orgId: string, kind = "mydata", countryCode = "GR") => ({
  orgId,
  countryCode,
  kind,
});
const ids = () => [...h.redis.sync.keys()].sort();

beforeEach(() => {
  h.redis.sync.clear();
  h.redis.failOn.clear();
  h.rows.length = 0;
  h.scheduled.length = 0;
  vi.clearAllMocks();
});

describe("reconcileIntegrationSchedulers", () => {
  it("schedules exactly the active credentials whose provider declares a sync", async () => {
    h.rows.push(
      row(A),
      row(B, "other"),
      row(C, "mydata", "XX"),
      row(C, "zz-sync", "ZZ"),
    );
    const result = await reconcileIntegrationSchedulers();
    expect(ids()).toEqual([`mydata|${A}`, `zz-sync|${C}`]);
    expect(h.redis.sync.get(`mydata|${A}`)).toBe(4 * 3_600_000);
    expect(h.redis.sync.get(`zz-sync|${C}`)).toBe(600_000);
    expect(result).toMatchObject({ scheduled: 2, removed: 0 });
  });

  it("gives one org with two kinds two schedulers", async () => {
    h.rows.push(row(A), row(A, "zz-sync", "ZZ"));
    await reconcileIntegrationSchedulers();
    expect(ids()).toEqual([`mydata|${A}`, `zz-sync|${A}`]);
  });

  it("leaves a scheduler with the declared interval alone unless refresh is set", async () => {
    h.rows.push(row(A));
    h.redis.sync.set(`mydata|${A}`, 4 * 3_600_000);
    await reconcileIntegrationSchedulers();
    expect(h.scheduled).toEqual([]);
    await reconcileIntegrationSchedulers({ refresh: true });
    expect(h.scheduled).toEqual([`mydata|${A}`]);
  });

  it("renews a scheduler whose interval differs from the declared one", async () => {
    h.rows.push(row(A));
    h.redis.sync.set(`mydata|${A}`, 1);
    const result = await reconcileIntegrationSchedulers();
    expect(h.redis.sync.get(`mydata|${A}`)).toBe(4 * 3_600_000);
    expect(result.scheduled).toBe(1);
  });

  it("removes a scheduler whose credential went, and says so", async () => {
    h.rows.push(row(A));
    h.redis.sync.set(`mydata|${A}`, 1);
    h.redis.sync.set(`mydata|${STRAY}`, 1);
    const result = await reconcileIntegrationSchedulers();
    expect(ids()).toEqual([`mydata|${A}`]);
    expect(result.removed).toBe(1);
    expect(h.info).toHaveBeenCalledWith(
      "integration scheduler removed",
      expect.objectContaining({
        orgId: STRAY,
        kind: "mydata",
        reason: "no active credential",
      }),
    );
  });

  it("names the reason: the provider declares no sync for a credential that is still active", async () => {
    h.rows.push(row(A), row(B, "other"));
    h.redis.sync.set(`mydata|${A}`, 4 * 3_600_000);
    h.redis.sync.set(`other|${B}`, 1);
    await reconcileIntegrationSchedulers();
    expect(h.info).toHaveBeenCalledWith(
      "integration scheduler removed",
      expect.objectContaining({
        orgId: B,
        reason: "provider declares no sync",
      }),
    );
  });

  it("removes nothing when the lookup returns no credentials at all", async () => {
    h.redis.sync.set(`mydata|${A}`, 1);
    const result = await reconcileIntegrationSchedulers();
    expect(ids()).toEqual([`mydata|${A}`]);
    expect(result.removed).toBe(0);
    expect(h.warn).toHaveBeenCalledWith(
      "integration reconcile saw no credentials; keeping every scheduler",
      expect.objectContaining({ schedulers: 1 }),
    );
  });

  it("keeps a scheduler whose credential was saved after the first read", async () => {
    h.rows.push(row(B));
    h.redis.sync.set(`mydata|${A}`, 1);
    const second = vi.fn(async () => [row(A)]);
    const { system } = await import("@/lib/tenancy/system");
    const original = system.activeIntegrationCredentials;
    system.activeIntegrationCredentials = ((orgId?: string) =>
      orgId === A
        ? second()
        : original(orgId)) as typeof system.activeIntegrationCredentials;
    try {
      const result = await reconcileIntegrationSchedulers();
      expect(ids()).toContain(`mydata|${A}`);
      expect(result.removed).toBe(0);
    } finally {
      system.activeIntegrationCredentials = original;
    }
  });

  it("goes on with the other orgs when one cannot be scheduled", async () => {
    h.rows.push(row(A), row(B), row(C));
    h.redis.failOn.add(B);
    const result = await reconcileIntegrationSchedulers();
    expect(ids()).toEqual([`mydata|${A}`, `mydata|${C}`]);
    expect(result.scheduled).toBe(2);
    expect(h.warn).toHaveBeenCalledWith(
      "could not schedule integration sync",
      expect.objectContaining({ orgId: B }),
    );
  });
});
