import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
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

const { reconcileMydataSchedulers, activeMydataCredential } =
  await import("../../lib/jobs/mydata-schedulers");

describe("activeMydataCredential", () => {
  const dialect = new PgDialect();

  it("keeps the org filter for an empty org id", () => {
    const { params } = dialect.sqlToQuery(activeMydataCredential("")!);
    expect(params).toEqual(["", "mydata", true]);
  });

  it("has no org filter when no org is named", () => {
    const { params } = dialect.sqlToQuery(activeMydataCredential()!);
    expect(params).toEqual(["mydata", true]);
  });
});

describe("reconcileMydataSchedulers", () => {
  let teardown: () => Promise<void>;
  let active: string;
  let activeFails: string;
  let inactive: string;
  let otherKind: string;
  let late: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const orgs = await ctx.db
      .insert(organisations)
      .values(
        ["a", "b", "c", "d", "e"].map((n) => ({
          name: n,
          slug: `sched-${n}`,
          countryCode: "GR",
        })),
      )
      .returning();
    [active, activeFails, inactive, otherKind, late] = orgs.map((o) => o.id);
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

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("schedules active orgs only, removes strays, and survives one failure", async () => {
    const stray = "99999999-9999-4999-8999-999999999999";
    q.scheduleMydataSync.mockImplementation(async (orgId: string) => {
      if (orgId === activeFails) throw new Error("redis");
    });
    q.unscheduleMydataSync.mockResolvedValue(undefined);
    q.listMydataScheduledOrgIds.mockResolvedValue([inactive, stray]);

    const result = await reconcileMydataSchedulers();

    const scheduled = q.scheduleMydataSync.mock.calls.map((c) => c[0]);
    expect(scheduled.sort()).toEqual([active, activeFails].sort());
    const removed = q.unscheduleMydataSync.mock.calls.map((c) => c[0]);
    expect(removed.sort()).toEqual([inactive, stray].sort());
    expect(result).toEqual({ scheduled: 1, removed: 2 });
  });

  it("does not re-upsert schedulers that already exist", async () => {
    q.scheduleMydataSync.mockResolvedValue(undefined);
    q.unscheduleMydataSync.mockResolvedValue(undefined);
    q.listMydataScheduledOrgIds.mockResolvedValue([
      active,
      activeFails,
      inactive,
    ]);

    const result = await reconcileMydataSchedulers();

    expect(q.scheduleMydataSync).not.toHaveBeenCalled();
    expect(q.unscheduleMydataSync.mock.calls.map((c) => c[0])).toEqual([
      inactive,
    ]);
    expect(result).toEqual({ scheduled: 0, removed: 1 });
  });

  it("refresh re-upserts every wanted org", async () => {
    q.scheduleMydataSync.mockResolvedValue(undefined);
    q.unscheduleMydataSync.mockResolvedValue(undefined);
    q.listMydataScheduledOrgIds.mockResolvedValue([active, activeFails]);

    const result = await reconcileMydataSchedulers({ refresh: true });

    const scheduled = q.scheduleMydataSync.mock.calls.map((c) => c[0]);
    expect(scheduled.sort()).toEqual([active, activeFails].sort());
    expect(result.scheduled).toBe(2);
  });

  it("keeps a scheduler whose credential was saved after the first read", async () => {
    q.scheduleMydataSync.mockResolvedValue(undefined);
    q.unscheduleMydataSync.mockResolvedValue(undefined);
    q.listMydataScheduledOrgIds.mockImplementation(async () => {
      await dbHolder.current.insert(countryIntegrationCredentials).values({
        orgId: late,
        countryCode: "GR",
        kind: "mydata",
        isActive: true,
        configJson: {},
      });
      return [late];
    });

    const result = await reconcileMydataSchedulers();

    expect(q.unscheduleMydataSync).not.toHaveBeenCalled();
    expect(result.removed).toBe(0);

    await dbHolder.current
      .delete(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.orgId, late));
  });
});
