import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages } from "@opentab/db/schema";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import {
  createBuildingPackage,
  getPackageForDownload,
  listPackages,
  markPackageFailed,
} from "@/lib/accountant-package";

describe("accountant package rows", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let a: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let b: Awaited<ReturnType<typeof seedOrgWithUser>>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    a = await seedOrgWithUser(db, "rows-a");
    b = await seedOrgWithUser(db, "rows-b");
  });

  afterAll(async () => {
    await teardown();
  });

  async function insert(
    org: typeof a,
    fields: Partial<typeof accountantPackages.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(accountantPackages)
      .values({
        orgId: org.orgId,
        createdBy: org.userId,
        period: "2026-03",
        status: "ready",
        filePath: `${org.orgId}/packages/x.zip`,
        ...fields,
      })
      .returning();
    return row;
  }

  describe("createBuildingPackage", () => {
    it("starts one build per org and month", async () => {
      const first = await createBuildingPackage(a.orgId, a.userId, "2026-01");
      const second = await createBuildingPackage(a.orgId, a.userId, "2026-01");
      expect(first.created).toBe(true);
      expect(second).toEqual({ id: first.id, created: false });
    });

    it("allows the same month in another org", async () => {
      const mine = await createBuildingPackage(a.orgId, a.userId, "2026-02");
      const theirs = await createBuildingPackage(b.orgId, b.userId, "2026-02");
      expect(theirs.created).toBe(true);
      expect(theirs.id).not.toBe(mine.id);
    });

    it("allows a new build after a failed one", async () => {
      const first = await createBuildingPackage(a.orgId, a.userId, "2026-04");
      await markPackageFailed(a.orgId, first.id);
      const retry = await createBuildingPackage(a.orgId, a.userId, "2026-04");
      expect(retry.created).toBe(true);
    });
  });

  describe("getPackageForDownload", () => {
    it("returns a ready package of the org", async () => {
      const row = await insert(a);
      expect(await getPackageForDownload(a.orgId, row.id)).toEqual({
        id: row.id,
        period: "2026-03",
        filePath: row.filePath,
      });
    });

    it("returns null for another org's package", async () => {
      const row = await insert(a);
      expect(await getPackageForDownload(b.orgId, row.id)).toBeNull();
    });

    it("returns null for unknown and malformed ids", async () => {
      expect(
        await getPackageForDownload(
          a.orgId,
          "00000000-0000-4000-8000-000000000000",
        ),
      ).toBeNull();
      expect(await getPackageForDownload(a.orgId, "not-a-uuid")).toBeNull();
      expect(await getPackageForDownload(a.orgId, "' OR 1=1 --")).toBeNull();
    });

    it("returns null when not ready or expired", async () => {
      const building = await insert(a, {
        status: "building",
        period: "2025-01",
      });
      const failed = await insert(a, { status: "failed", period: "2025-02" });
      const expired = await insert(a, {
        expiresAt: new Date(Date.now() - 1000),
        period: "2025-03",
      });
      for (const row of [building, failed, expired]) {
        expect(await getPackageForDownload(a.orgId, row.id)).toBeNull();
      }
    });
  });

  describe("listPackages / markPackageFailed", () => {
    it("lists only the org's packages for the month", async () => {
      await insert(a, { period: "2023-07" });
      await insert(b, { period: "2023-07" });
      const rows = await listPackages(a.orgId, "2023-07");
      expect(rows).toHaveLength(1);
      expect(rows[0].orgId).toBe(a.orgId);
    });

    it("does not fail another org's package", async () => {
      const row = await insert(a, { status: "building", period: "2023-08" });
      await markPackageFailed(b.orgId, row.id);
      const [still] = await listPackages(a.orgId, "2023-08");
      expect(still.status).toBe("building");
      await markPackageFailed(a.orgId, row.id);
      const [failed] = await listPackages(a.orgId, "2023-08");
      expect(failed.status).toBe("failed");
    });
  });
});
