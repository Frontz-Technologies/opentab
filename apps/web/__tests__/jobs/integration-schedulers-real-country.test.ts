import { beforeEach, describe, expect, it, vi } from "vitest";

// Redis, the credential lookup and the fallback provider are faked: the Greek provider and the registry are real.
const h = vi.hoisted(() => ({
  redis: new Map<string, number>(),
  rows: [] as { orgId: string; countryCode: string; kind: string }[],
}));

// The fallback provider for an unknown country declares the same kind, so only
// the country check keeps a stray row from being scheduled.
vi.mock("@/lib/country/providers/international", () => ({
  internationalProvider: {
    code: "INTL",
    integrations: [
      {
        kind: "mydata",
        label: "fallback",
        sync: { everyMs: 60_000, run: async () => ({ status: "completed" }) },
      },
    ],
  },
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/lib/tenancy/system", () => ({
  system: {
    activeIntegrationCredentials: async (orgId?: string) =>
      h.rows.filter((r) => orgId === undefined || r.orgId === orgId),
  },
}));
vi.mock("../../lib/jobs/queues", () => ({
  listIntegrationSchedulers: async () =>
    [...h.redis].map(([k, everyMs]) => {
      const [kind, orgId] = k.split("|");
      return { kind: kind!, orgId: orgId!, everyMs };
    }),
  scheduleIntegrationSync: async (
    kind: string,
    orgId: string,
    everyMs: number,
  ) => {
    h.redis.set(`${kind}|${orgId}`, everyMs);
  },
  unscheduleIntegrationSync: async (kind: string, orgId: string) => {
    h.redis.delete(`${kind}|${orgId}`);
  },
  listLegacyMydataSchedulerOrgIds: async () => [],
  removeLegacyMydataScheduler: async () => {},
  removeLegacyMydataReconcile: async () => {},
}));

import { reconcileIntegrationSchedulers } from "../../lib/jobs/integration-schedulers";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

beforeEach(() => {
  h.redis.clear();
  h.rows.length = 0;
});

describe("reconcile with the real country registry", () => {
  it("schedules a Greek myDATA credential every four hours", async () => {
    h.rows.push({ orgId: A, countryCode: "GR", kind: "mydata" });
    await reconcileIntegrationSchedulers();
    expect(h.redis.get(`mydata|${A}`)).toBe(14_400_000);
  });

  it("schedules nothing for a country that is not registered, whatever the kind", async () => {
    h.rows.push({ orgId: B, countryCode: "XX", kind: "mydata" });
    await reconcileIntegrationSchedulers();
    expect([...h.redis.keys()]).toEqual([]);
  });
});
