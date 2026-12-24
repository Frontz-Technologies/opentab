import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { randomBytes } from "crypto";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  countryIntegrationCredentials,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { QueueUnavailableError } from "../lib/jobs/deadline";

// The sync controls: who may use them, what they write, and that none of them
// can reach the tax authority.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    getSession: vi.fn(),
    scheduleIntegrationSync: vi.fn(),
    unscheduleIntegrationSync: vi.fn(),
    enqueueIntegrationSync: vi.fn(),
    client: vi.fn(),
    scheduledStartDates: [] as (string | null)[],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: m.getSession }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs", () => ({
  scheduleIntegrationSync: m.scheduleIntegrationSync,
  unscheduleIntegrationSync: m.unscheduleIntegrationSync,
  enqueueIntegrationSync: m.enqueueIntegrationSync,
  enqueueSourceRead: vi.fn(),
  QueueUnavailableError,
}));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataClient: m.client,
}));

process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("hex");

const credentialActions =
  await import("../app/(app)/settings/integrations/mydata/actions");
const { markRunStarted } =
  await import("../lib/country/providers/gr/integrations/mydata/inbound/sync-state");
const syncActions =
  await import("../app/(app)/settings/integrations/mydata/sync-actions");

function form(startDate?: string) {
  const f = new FormData();
  f.set("aadeUserId", "user1");
  f.set("subscriptionKey", "fictional-key");
  f.set("environment", "sandbox");
  if (startDate) f.set("startDate", startDate);
  return f;
}

describe("myDATA sync actions", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let n = 0;
  const db = () => dbHolder.current;

  const cursorOf = async (org: string, connector = "mydata:received") => {
    const [row] = await db()
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, org),
          eq(connectorSyncStates.connector, connector),
        ),
      );
    return row?.cursorJson as { startDate: string; baselineMark: string };
  };

  function session(role: string) {
    m.getSession.mockResolvedValue({
      user: { id: "u1" },
      role,
      org: { id: orgId, countryCode: "GR" },
    });
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    orgId = await seedOrg(db(), `sync-actions-${++n}`);
    for (const f of [
      m.scheduleIntegrationSync,
      m.unscheduleIntegrationSync,
      m.enqueueIntegrationSync,
      m.client,
    ]) {
      f.mockReset().mockResolvedValue(undefined);
    }
    session("owner");
  });

  async function connect(startDate = "2025-03-01") {
    await credentialActions.saveMyDataCredentials(form(startDate));
    m.scheduleIntegrationSync.mockClear();
    m.enqueueIntegrationSync.mockClear();
  }

  describe("permissions", () => {
    it.each(["member", "viewer"])("%s cannot use any control", async (role) => {
      await connect();
      session(role);
      const results = [
        await syncActions.syncNow(),
        await syncActions.rescan(),
        await syncActions.saveStartDate("2025-05-01"),
      ];
      expect(results).toEqual(Array(3).fill({ ok: false, error: "forbidden" }));
      expect(m.enqueueIntegrationSync).not.toHaveBeenCalled();
      expect((await cursorOf(orgId)).startDate).toBe("2025-03-01");
    });

    it("a signed-out call throws", async () => {
      m.getSession.mockResolvedValue(null);
      await expect(syncActions.syncNow()).rejects.toThrow("Unauthorized");
    });

    it("without credentials every control is refused", async () => {
      expect(await syncActions.syncNow()).toEqual({
        ok: false,
        error: "noCredentials",
      });
      expect(await syncActions.rescan()).toEqual({
        ok: false,
        error: "noCredentials",
      });
      expect(await syncActions.saveStartDate("2025-05-01")).toEqual({
        ok: false,
        error: "noCredentials",
      });
      expect(m.enqueueIntegrationSync).not.toHaveBeenCalled();
    });

    it("the shared demo account holds no credentials, so no control queues a run", async () => {
      m.getSession.mockResolvedValue({
        user: { id: "u1", isDemo: true },
        role: "owner",
        org: { id: orgId, countryCode: "GR" },
      });
      expect(await syncActions.syncNow()).toEqual({
        ok: false,
        error: "noCredentials",
      });
      expect(await syncActions.rescan()).toEqual({
        ok: false,
        error: "noCredentials",
      });
      expect(m.enqueueIntegrationSync).not.toHaveBeenCalled();
      expect(m.scheduleIntegrationSync).not.toHaveBeenCalled();
    });

    it("the shared demo account cannot queue a run, even with a credential", async () => {
      await connect();
      m.getSession.mockResolvedValue({
        user: { id: "u1", isDemo: true },
        role: "owner",
        org: { id: orgId, countryCode: "GR" },
      });
      expect(await syncActions.syncNow()).toEqual({
        ok: false,
        error: "demo_limit",
      });
      expect(await syncActions.rescan()).toEqual({
        ok: false,
        error: "demo_limit",
      });
      expect(m.enqueueIntegrationSync).not.toHaveBeenCalled();
      expect((await cursorOf(orgId)).startDate).toBe("2025-03-01");
    });

    it("a credential stored for another country does not count", async () => {
      await connect();
      await db()
        .update(countryIntegrationCredentials)
        .set({ countryCode: "DE" })
        .where(eq(countryIntegrationCredentials.orgId, orgId));
      expect(await syncActions.syncNow()).toEqual({
        ok: false,
        error: "noCredentials",
      });
    });

    it("another organisation's credentials do not count", async () => {
      await connect();
      const other = await seedOrg(db(), `sync-actions-other-${n}`);
      m.getSession.mockResolvedValue({
        user: { id: "u1" },
        role: "owner",
        org: { id: other, countryCode: "GR" },
      });
      expect(await syncActions.syncNow()).toEqual({
        ok: false,
        error: "noCredentials",
      });
    });
  });

  describe("Sync now", () => {
    it("queues one manual run", async () => {
      await connect();
      expect(await syncActions.syncNow()).toEqual({ ok: true });
      expect(m.enqueueIntegrationSync).toHaveBeenCalledTimes(1);
      expect(m.enqueueIntegrationSync).toHaveBeenCalledWith(
        "mydata",
        orgId,
        "manual",
      );
    });

    it("is allowed after an auth error", async () => {
      await connect();
      await db()
        .update(connectorSyncStates)
        .set({ lastError: "auth" })
        .where(eq(connectorSyncStates.orgId, orgId));
      expect(await syncActions.syncNow()).toEqual({ ok: true });
      expect(m.enqueueIntegrationSync).toHaveBeenCalledWith(
        "mydata",
        orgId,
        "manual",
      );
    });
  });

  describe("job queue unavailable (Redis down)", () => {
    it("Sync now answers unavailable and does not throw", async () => {
      await connect();
      m.enqueueIntegrationSync.mockRejectedValue(new QueueUnavailableError());
      expect(await syncActions.syncNow()).toEqual({
        ok: false,
        error: "unavailable",
      });
    });

    it("Check history again answers unavailable; the reset is kept and safe to repeat", async () => {
      await connect();
      m.enqueueIntegrationSync.mockRejectedValue(new QueueUnavailableError());
      expect(await syncActions.rescan()).toEqual({
        ok: false,
        error: "unavailable",
      });
      const cursor = await cursorOf(orgId);
      expect(cursor.baselineMark).toBe("0");
      expect(cursor.startDate).toBe("2025-03-01");

      m.enqueueIntegrationSync.mockResolvedValue(undefined);
      expect(await syncActions.rescan()).toEqual({ ok: true });
    });

    it("an error that is not an outage still throws", async () => {
      await connect();
      m.enqueueIntegrationSync.mockRejectedValue(new Error("boom"));
      await expect(syncActions.syncNow()).rejects.toThrow("boom");
    });
  });

  describe("Check history again during a run", () => {
    const setRun = (over: object) =>
      db()
        .update(connectorSyncStates)
        .set(over)
        .where(eq(connectorSyncStates.orgId, orgId));

    it("says a run is already going, and changes and queues nothing", async () => {
      await connect();
      const before = await cursorOf(orgId);
      await setRun({ lastStartedAt: new Date(), lastSuccessAt: null });
      expect(await syncActions.rescan()).toEqual({
        ok: false,
        error: "running",
      });
      expect(await cursorOf(orgId)).toEqual(before);
      expect(m.enqueueIntegrationSync).not.toHaveBeenCalled();
    });

    it("says a run is going when it started after an earlier failed run", async () => {
      await connect();
      const before = await cursorOf(orgId);
      await setRun({ lastError: "auth", lastStartedAt: new Date() });
      await markRunStarted(orgId, "mydata:received");
      expect(await syncActions.rescan()).toEqual({
        ok: false,
        error: "running",
      });
      expect(await cursorOf(orgId)).toEqual(before);
    });

    it("is allowed after a run that failed, not told it is still running", async () => {
      await connect();
      await setRun({
        lastStartedAt: new Date(),
        lastSuccessAt: null,
        lastError: "auth",
      });
      expect(await syncActions.rescan()).toEqual({ ok: true });
    });

    it("is allowed once the run has finished", async () => {
      await connect();
      const started = new Date(Date.now() - 60_000);
      await setRun({ lastStartedAt: started, lastSuccessAt: new Date() });
      expect(await syncActions.rescan()).toEqual({ ok: true });
      expect(m.enqueueIntegrationSync).toHaveBeenCalledWith(
        "mydata",
        orgId,
        "manual",
      );
    });
  });

  describe("Check history again after the credentials moved to another environment", () => {
    it("keeps the saved start date instead of going back to 1 January", async () => {
      await connect("2024-07-01");
      await db()
        .update(connectorSyncStates)
        .set({
          cursorJson: {
            ...(await cursorOf(orgId)),
            environment: "production",
          },
        })
        .where(eq(connectorSyncStates.orgId, orgId));
      expect(await syncActions.rescan()).toEqual({ ok: true });
      const cursor = await cursorOf(orgId);
      expect(cursor.startDate).toBe("2024-07-01");
      expect(cursor.baselineMark).toBe("0");
    });
  });

  describe("Check history again", () => {
    it("sends the baseline back to zero, keeps the start date, then queues", async () => {
      await connect();
      await db()
        .update(connectorSyncStates)
        .set({
          cursorJson: {
            ...(await cursorOf(orgId)),
            baselineMark: "400000000000099",
            maxMarkSeen: "400000000000099",
          },
        })
        .where(eq(connectorSyncStates.orgId, orgId));
      expect(await syncActions.rescan()).toEqual({ ok: true });
      const cursor = await cursorOf(orgId);
      expect(cursor.baselineMark).toBe("0");
      expect(cursor.startDate).toBe("2025-03-01");
      expect(m.enqueueIntegrationSync).toHaveBeenCalledWith(
        "mydata",
        orgId,
        "manual",
      );
    });
  });

  describe("start date", () => {
    it("saves a valid date for both directions and queues nothing", async () => {
      await connect();
      expect(await syncActions.saveStartDate("2025-06-01")).toEqual({
        ok: true,
      });
      expect((await cursorOf(orgId)).startDate).toBe("2025-06-01");
      expect((await cursorOf(orgId, "mydata:transmitted")).startDate).toBe(
        "2025-06-01",
      );
      expect(m.enqueueIntegrationSync).not.toHaveBeenCalled();
    });

    it("an earlier date reads the history again", async () => {
      await connect();
      await syncActions.saveStartDate("2025-06-01");
      await syncActions.saveStartDate("2025-01-01");
      const cursor = await cursorOf(orgId);
      expect(cursor).toMatchObject({
        startDate: "2025-01-01",
        baselineMark: "0",
      });
    });

    it.each([
      ["a future date", "2999-01-01"],
      ["a date before 2021", "2020-12-31"],
      ["a bad value", "not-a-date"],
      ["an impossible day", "2025-02-30"],
    ])("refuses %s", async (_name, value) => {
      await connect();
      expect(await syncActions.saveStartDate(value)).toEqual({
        ok: false,
        error: "invalidDate",
      });
      expect((await cursorOf(orgId)).startDate).toBe("2025-03-01");
    });

    it("leaves other organisations alone", async () => {
      await connect();
      const mine = orgId;
      const other = await seedOrg(db(), `sync-actions-peer-${n}`);
      session("owner");
      m.getSession.mockResolvedValue({
        user: { id: "u1" },
        role: "owner",
        org: { id: other, countryCode: "GR" },
      });
      await credentialActions.saveMyDataCredentials(form("2024-01-01"));
      m.getSession.mockResolvedValue({
        user: { id: "u1" },
        role: "owner",
        org: { id: mine, countryCode: "GR" },
      });
      await syncActions.saveStartDate("2025-09-01");
      expect((await cursorOf(other)).startDate).toBe("2024-01-01");
    });
  });

  describe("first credentials save", () => {
    it("writes the chosen start date before the schedule is created", async () => {
      m.scheduleIntegrationSync.mockImplementation(
        async (_kind: string, org: string) => {
          m.scheduledStartDates.push((await cursorOf(org))?.startDate ?? null);
        },
      );
      m.scheduledStartDates.length = 0;
      expect(
        await credentialActions.saveMyDataCredentials(form("2024-07-01")),
      ).toMatchObject({ ok: true });
      // The save does not wait for the queue, so the schedule call lands later.
      await vi.waitFor(() =>
        expect(m.scheduledStartDates).toEqual(["2024-07-01"]),
      );
    });

    it("refuses a bad start date and saves nothing", async () => {
      const result = await credentialActions.saveMyDataCredentials(
        form("2999-01-01"),
      );
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "invalid_input",
          issues: [{ path: "reason", message: "start_date_invalid" }],
        },
      });
      expect(await credentialActions.getMyDataCredentialsStatus()).toEqual({
        ok: true,
        data: null,
      });
      expect(m.scheduleIntegrationSync).not.toHaveBeenCalled();
    });

    it("a later save with a new key keeps the saved start date", async () => {
      await connect("2025-03-01");
      await credentialActions.saveMyDataCredentials(form("2021-01-01"));
      expect((await cursorOf(orgId)).startDate).toBe("2025-03-01");
    });
  });

  it("no control builds a client for AADE", async () => {
    await connect();
    await syncActions.syncNow();
    await syncActions.rescan();
    await syncActions.saveStartDate("2025-06-01");
    expect(m.client).not.toHaveBeenCalled();
  });
});
