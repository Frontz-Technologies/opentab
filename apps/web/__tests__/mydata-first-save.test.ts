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
import { connectorSyncStates } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { QueueUnavailableError } from "../lib/jobs/deadline";

// The first save of the myDATA login: the chosen start date is in place before
// the first run is scheduled.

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

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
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

function form(startDate?: string) {
  const f = new FormData();
  f.set("aadeUserId", "user1");
  f.set("subscriptionKey", "fictional-key");
  f.set("environment", "sandbox");
  if (startDate) f.set("startDate", startDate);
  return f;
}

describe("myDATA first save", () => {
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
    m.getSession.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: orgId, countryCode: "GR" },
    });
  });

  async function connect(startDate = "2025-03-01") {
    await credentialActions.saveMyDataCredentials(form(startDate));
    m.scheduleIntegrationSync.mockClear();
    m.enqueueIntegrationSync.mockClear();
  }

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
});
