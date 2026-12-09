import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  countryIntegrationCredentials,
  organisations,
} from "@opentab/db/schema";

const { dbHolder, q } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  q: {
    scheduleMydataSync: vi.fn(),
    unscheduleMydataSync: vi.fn(),
    listMydataScheduledOrgIds: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("../../lib/jobs/queues", () => q);

const { reconcileMydataSchedulers } =
  await import("../../lib/jobs/mydata-schedulers");

describe("reconcileMydataSchedulers", () => {
  let teardown: () => Promise<void>;
  let active: string;
  let activeFails: string;
  let inactive: string;
  let otherKind: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const orgs = await ctx.db
      .insert(organisations)
      .values(
        ["a", "b", "c", "d"].map((n) => ({
          name: n,
          slug: `sched-${n}`,
          countryCode: "GR",
        })),
      )
      .returning();
    [active, activeFails, inactive, otherKind] = orgs.map((o) => o.id);
    const row = (orgId: string, kind: string, isActive: boolean) => ({
      orgId,
      countryCode: "GR",
      kind,
      isActive,
      configJson: {},
    });
    await ctx.db
      .insert(countryIntegrationCredentials)
      .values([
        row(active, "mydata", true),
        row(activeFails, "mydata", true),
        row(inactive, "mydata", false),
        row(otherKind, "other", true),
      ]);
  });

  afterAll(async () => {
    await teardown();
  });

  it("schedules active orgs only, removes strays, and survives one failure", async () => {
    const stray = "99999999-9999-4999-8999-999999999999";
    q.scheduleMydataSync.mockImplementation(async (orgId: string) => {
      if (orgId === activeFails) throw new Error("redis");
    });
    q.unscheduleMydataSync.mockResolvedValue(undefined);
    q.listMydataScheduledOrgIds.mockResolvedValue([active, inactive, stray]);

    const result = await reconcileMydataSchedulers();

    const scheduled = q.scheduleMydataSync.mock.calls.map((c) => c[0]);
    expect(scheduled.sort()).toEqual([active, activeFails].sort());
    const removed = q.unscheduleMydataSync.mock.calls.map((c) => c[0]);
    expect(removed.sort()).toEqual([inactive, stray].sort());
    expect(result).toEqual({ scheduled: 1, removed: 2 });
  });
});
