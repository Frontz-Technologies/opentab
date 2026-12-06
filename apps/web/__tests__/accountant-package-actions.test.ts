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
import { accountantPackages } from "@opentab/db/schema";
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
      org: { id: org.orgId },
      user: { id: org.userId },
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
    expect(enqueueMock).toHaveBeenCalledWith("build-accountant-package", {
      orgId: org.orgId,
      packageId: rows[0].id,
    });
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
