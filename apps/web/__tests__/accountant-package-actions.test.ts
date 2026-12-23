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
import { accountantPackages, users } from "@opentab/db/schema";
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
vi.mock("@/lib/jobs", () => ({
  enqueue: enqueueMock,
  enqueueSourceRead: vi.fn(),
  QUEUE: { BUILD_ACCOUNTANT_PACKAGE: "build-accountant-package" },
}));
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
    expect(await startBuild("2026-3")).toEqual({
      success: false,
      error: "invalidPeriod",
    });
    expect(await startBuild("2099-01")).toEqual({
      success: false,
      error: "futurePeriod",
    });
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
        if (rejected)
          expect(result).toEqual({ success: false, error: "futurePeriod" });
        else expect(result.success).toBe(true);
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

    expect(result.success).toBe(true);
    const rows = await rowsFor("2026-03");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orgId: org.orgId,
      createdBy: org.userId,
      status: "building",
    });
    // The package id is the job id, so a retry after a lost reply adds nothing.
    expect(enqueueMock).toHaveBeenCalledWith(
      "build-accountant-package",
      { orgId: org.orgId, packageId: rows[0].id },
      { jobId: rows[0].id },
    );
  });

  it("starts no second build while one is running", async () => {
    await startBuild("2026-02");
    enqueueMock.mockClear();
    const again = await startBuild("2026-02");

    expect(again.success).toBe(true);
    expect(await rowsFor("2026-02")).toHaveLength(1);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("marks the build failed when the queue is unreachable", async () => {
    enqueueMock.mockRejectedValue(new Error("redis down"));
    const result = await startBuild("2026-01");

    expect(result).toEqual({ success: false, error: "enqueueFailed" });
    const rows = await rowsFor("2026-01");
    expect(rows[0].status).toBe("failed");
  });
});
