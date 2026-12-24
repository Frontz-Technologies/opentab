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
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  countryIntegrationCredentials,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

// Saving or deleting myDATA credentials must keep
// the scheduler right, and a Redis failure must never fail the action.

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
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: m.getSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs", () => ({
  scheduleIntegrationSync: m.scheduleIntegrationSync,
  unscheduleIntegrationSync: m.unscheduleIntegrationSync,
  enqueueIntegrationSync: m.enqueueIntegrationSync,
}));

process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("hex");

const { enabledIntegrations } = await import("@/lib/country");
const mydata =
  await import("../app/(app)/settings/integrations/mydata/actions");

function form() {
  const f = new FormData();
  f.set("aadeUserId", "user1");
  f.set("subscriptionKey", "fictional-key");
  f.set("environment", "sandbox");
  return f;
}

describe("myDATA credential actions", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    orgId = await seedOrg(dbHolder.current, `cred-actions-${++n}`);
    m.getSession.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: orgId, countryCode: "GR" },
    });
    for (const f of Object.values(m)) {
      if (f !== m.getSession) f.mockReset().mockResolvedValue(undefined);
    }
  });

  async function seedAuthError() {
    await dbHolder.current.insert(connectorSyncStates).values({
      orgId,
      connector: "mydata:received",
      lastError: "auth",
    });
  }

  for (const [name, save, remove] of [
    [
      "settings page",
      () => mydata.saveMyDataCredentials(form()),
      () => mydata.deleteMyDataCredentials(),
    ],
  ] as const) {
    describe(name, () => {
      it("schedules the sync after a save", async () => {
        expect(await save()).toMatchObject({ success: true });
        expect(m.scheduleIntegrationSync).toHaveBeenCalledWith(
          "mydata",
          orgId,
          4 * 60 * 60 * 1000,
        );
        expect(m.enqueueIntegrationSync).not.toHaveBeenCalled();
      });

      it("queues a run at once when the save cleared an auth error", async () => {
        await seedAuthError();
        await save();
        expect(m.enqueueIntegrationSync).toHaveBeenCalledWith(
          "mydata",
          orgId,
          "manual",
        );
        const [row] = await dbHolder.current
          .select()
          .from(connectorSyncStates)
          .where(eq(connectorSyncStates.orgId, orgId));
        expect(row.lastError).toBeNull();
      });

      it("a Redis failure does not fail the save or the delete", async () => {
        m.scheduleIntegrationSync.mockRejectedValue(new Error("redis down"));
        m.enqueueIntegrationSync.mockRejectedValue(new Error("redis down"));
        m.unscheduleIntegrationSync.mockRejectedValue(new Error("redis down"));
        expect(await save()).toMatchObject({ success: true });
        const saved = await dbHolder.current
          .select()
          .from(countryIntegrationCredentials)
          .where(eq(countryIntegrationCredentials.orgId, orgId));
        expect(saved).toHaveLength(1);
        expect(await remove()).toMatchObject({ success: true });
        expect(m.unscheduleIntegrationSync).toHaveBeenCalledWith(
          "mydata",
          orgId,
        );
        const left = await dbHolder.current
          .select()
          .from(countryIntegrationCredentials)
          .where(eq(countryIntegrationCredentials.orgId, orgId));
        expect(left).toHaveLength(0);
      });
    });
  }

  describe("the shared demo account", () => {
    const demoSession = () =>
      m.getSession.mockResolvedValue({
        user: { id: "u1", isDemo: true },
        role: "owner",
        org: { id: orgId, countryCode: "GR" },
      });
    const stored = () =>
      dbHolder.current
        .select()
        .from(countryIntegrationCredentials)
        .where(eq(countryIntegrationCredentials.orgId, orgId));

    it("is refused: no row, no sync", async () => {
      demoSession();
      expect(await mydata.saveMyDataCredentials(form())).toEqual({
        success: false,
        error: "demo_limit",
      });
      expect(await stored()).toHaveLength(0);
      expect(m.scheduleIntegrationSync).not.toHaveBeenCalled();
      expect(m.enqueueIntegrationSync).not.toHaveBeenCalled();
    });

    it("an owner of another organisation gets past", async () => {
      expect(await mydata.saveMyDataCredentials(form())).toMatchObject({
        success: true,
      });
      expect(await stored()).toHaveLength(1);
      expect(m.scheduleIntegrationSync).toHaveBeenCalledWith(
        "mydata",
        orgId,
        expect.any(Number),
      );
    });
  });

  it("saving over an inactive credential enables myDATA again", async () => {
    await mydata.saveMyDataCredentials(form());
    await dbHolder.current
      .update(countryIntegrationCredentials)
      .set({ isActive: false })
      .where(eq(countryIntegrationCredentials.orgId, orgId));
    const org = { id: orgId, countryCode: "GR" };
    expect(await enabledIntegrations(dbHolder.current, org)).toEqual([]);

    await mydata.saveMyDataCredentials(form());

    const kinds = (await enabledIntegrations(dbHolder.current, org)).map(
      (i) => i.kind,
    );
    expect(kinds).toContain("mydata");
  });

  it("reconnecting an inactive credential uses the chosen start date", async () => {
    const first = form();
    first.set("startDate", "2025-01-01");
    await mydata.saveMyDataCredentials(first);
    await dbHolder.current
      .update(countryIntegrationCredentials)
      .set({ isActive: false })
      .where(eq(countryIntegrationCredentials.orgId, orgId));

    const again = form();
    again.set("startDate", "2024-03-01");
    await mydata.saveMyDataCredentials(again);

    expect((await mydata.getMyDataSyncStatus()).startDate).toBe("2024-03-01");
  });

  it("deleting an inactive credential removes it and does not enable myDATA", async () => {
    await mydata.saveMyDataCredentials(form());
    await dbHolder.current
      .update(countryIntegrationCredentials)
      .set({ isActive: false })
      .where(eq(countryIntegrationCredentials.orgId, orgId));

    await mydata.deleteMyDataCredentials();

    const rows = await dbHolder.current
      .select()
      .from(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.orgId, orgId));
    expect(rows).toHaveLength(0);
    const org = { id: orgId, countryCode: "GR" };
    expect(await enabledIntegrations(dbHolder.current, org)).toEqual([]);
  });

  describe("revalidation", () => {
    it("revalidates the myDATA settings page after a save", async () => {
      const { revalidatePath } = await import("next/cache");
      vi.mocked(revalidatePath).mockClear();

      await mydata.saveMyDataCredentials(form());

      expect(revalidatePath).toHaveBeenCalledWith(
        "/settings/integrations/mydata",
      );
      expect(revalidatePath).not.toHaveBeenCalledWith("/settings/mydata");
    });

    it("revalidates the myDATA settings page after a good connection test", async () => {
      const { MydataIntegration } =
        await import("@/lib/country/providers/gr/integrations/mydata");
      const spy = vi
        .spyOn(MydataIntegration, "validateCredentials")
        .mockResolvedValue({ ok: true });
      await mydata.saveMyDataCredentials(form());
      const { revalidatePath } = await import("next/cache");
      vi.mocked(revalidatePath).mockClear();

      expect(await mydata.testMyDataConnection()).toEqual({ success: true });

      expect(revalidatePath).toHaveBeenCalledWith(
        "/settings/integrations/mydata",
      );
      spy.mockRestore();
    });

    it("revalidates the myDATA settings page after a delete", async () => {
      const { revalidatePath } = await import("next/cache");
      vi.mocked(revalidatePath).mockClear();

      await mydata.deleteMyDataCredentials();

      expect(revalidatePath).toHaveBeenCalledWith(
        "/settings/integrations/mydata",
      );
      expect(revalidatePath).not.toHaveBeenCalledWith("/settings/mydata");
    });
  });
});
