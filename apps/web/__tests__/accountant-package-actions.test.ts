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
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages, jobOutbox, users } from "@opentab/db/schema";
import { capabilityReason } from "@/components/forms/capability-error";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";

const { dbHolder, sessionMock, enqueueMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  sessionMock: vi.fn(),
  enqueueMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: sessionMock }));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/jobs", async () => {
  const outbox = await import("@/lib/jobs/outbox");
  return {
    enqueue: enqueueMock,
    enqueueInTx: outbox.enqueueInTx,
    enqueueSourceRead: vi.fn(),
    QUEUE: { BUILD_ACCOUNTANT_PACKAGE: "build-accountant-package" },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { startBuild } from "@/app/(app)/accountant/actions";

describe("startBuild", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    org = await seedOrgWithUser(db, "actions-a");
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    sessionMock.mockReset().mockResolvedValue({
      org: { id: org.orgId, countryCode: "GR", defaultCurrency: "EUR" },
      user: { id: org.userId, locale: "en" },
      role: "owner",
    });
    enqueueMock.mockReset().mockResolvedValue({ id: "job-1" });
  });

  const rowsFor = (period: string) =>
    db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.period, period));

  it("requires a session", async () => {
    sessionMock.mockResolvedValue(null);
    await expect(startBuild("2026-03")).rejects.toThrow("Unauthorized");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed period and a future month", async () => {
    const bad = await startBuild("2026-3");
    expect(!bad.ok && bad.error.code).toBe("invalid_input");
    const future = await startBuild("2099-01");
    expect(!future.ok && capabilityReason(future.error)).toBe("future_period");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it.each([
    ["Europe/Athens", false],
    ["America/Los_Angeles", true],
  ] as const)(
    "judges 2026-07 by the user's own date in %s",
    async (zone, rejected) => {
      // 21:30 UTC on 30 June is already 1 July in Athens, still 30 June in Los Angeles.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-30T21:30:00Z"));
      try {
        await db
          .update(users)
          .set({ timezone: zone })
          .where(eq(users.id, org.userId));
        const result = await startBuild("2026-07");
        if (rejected) {
          expect(!result.ok && capabilityReason(result.error)).toBe(
            "future_period",
          );
        } else expect(result.ok).toBe(true);
      } finally {
        vi.useRealTimers();
        await db
          .update(users)
          .set({ timezone: "UTC" })
          .where(eq(users.id, org.userId));
        await db
          .delete(accountantPackages)
          .where(eq(accountantPackages.period, "2026-07"));
      }
    },
  );

  it("creates a building row and enqueues the job for the session org", async () => {
    const result = await startBuild("2026-03");

    expect(result.ok).toBe(true);
    const rows = await rowsFor("2026-03");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orgId: org.orgId,
      createdBy: org.userId,
      status: "building",
    });
    // The job is saved with the package; its row id is the job id, so the
    // quick enqueue after the commit and the outbox pass make one job.
    const saved = (
      await db.select().from(jobOutbox).where(eq(jobOutbox.orgId, org.orgId))
    ).find(
      (r) => (r.payload as { packageId: string }).packageId === rows[0].id,
    )!;
    expect(saved).toMatchObject({
      queue: "build-accountant-package",
      payload: { orgId: org.orgId, packageId: rows[0].id },
    });
    expect(enqueueMock).toHaveBeenCalledWith(
      "build-accountant-package",
      { orgId: org.orgId, packageId: rows[0].id },
      { jobId: saved.id },
    );
  });

  it("starts no second build while one is running", async () => {
    await startBuild("2026-02");
    enqueueMock.mockClear();
    const again = await startBuild("2026-02");

    expect(again.ok).toBe(true);
    expect(again.ok && again.data.created).toBe(false);
    expect(await rowsFor("2026-02")).toHaveLength(1);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("keeps the build and its saved job when the queue is unreachable", async () => {
    enqueueMock.mockRejectedValue(new Error("redis down"));
    const result = await startBuild("2026-01");

    expect(result.ok).toBe(true);
    const rows = await rowsFor("2026-01");
    expect(rows[0].status).toBe("building");
    const saved = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.orgId, org.orgId));
    expect(
      saved.map((r) => (r.payload as { packageId: string }).packageId),
    ).toContain(rows[0].id);
  });
});
