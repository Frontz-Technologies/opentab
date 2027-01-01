import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages } from "@opentab/db/schema";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";
import { orgScope } from "./helpers/org-scope";
import { seedReadyPackage } from "./helpers/share-fixture";
import * as lib from "@/lib/accountant-package";
import {
  createShare,
  getShareView,
  hashShareToken,
} from "@/lib/accountant-package";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));

import {
  createBuildingPackage,
  getPackageForDownload,
  listPackages,
  markPackageFailed,
  listShareEvents,
} from "./helpers/accountant-package-scoped";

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

  describe("stale building rows", () => {
    /** Moves created_at back by the given minutes, on the database clock. */
    async function age(id: string, minutes: number) {
      await db
        .update(accountantPackages)
        .set({ createdAt: sql`now() - make_interval(mins => ${minutes})` })
        .where(eq(accountantPackages.id, id));
    }

    it("does not block a new build once the old one is over 30 minutes", async () => {
      const old = await createBuildingPackage(a.orgId, a.userId, "2022-01");
      await age(old.id, 31);
      const retry = await createBuildingPackage(a.orgId, a.userId, "2022-01");
      expect(retry.created).toBe(true);
      const rows = await listPackages(a.orgId, "2022-01");
      expect(rows.find((r) => r.id === old.id)?.status).toBe("failed");
      expect(rows.find((r) => r.id === retry.id)?.status).toBe("building");
    });

    it("keeps a fresh build, so a double click gives one row", async () => {
      const first = await createBuildingPackage(a.orgId, a.userId, "2022-02");
      await age(first.id, 29);
      const second = await createBuildingPackage(a.orgId, a.userId, "2022-02");
      expect(second).toEqual({ id: first.id, created: false });
      expect(await listPackages(a.orgId, "2022-02")).toHaveLength(1);
    });

    it("shows an old building row as failed in the list", async () => {
      const old = await createBuildingPackage(a.orgId, a.userId, "2022-03");
      await age(old.id, 45);
      const [row] = await listPackages(a.orgId, "2022-03");
      expect(row.status).toBe("failed");
    });

    it("does not touch another org's old building row", async () => {
      const theirs = await createBuildingPackage(b.orgId, b.userId, "2022-04");
      await age(theirs.id, 90);
      await createBuildingPackage(a.orgId, a.userId, "2022-04");
      await listPackages(a.orgId, "2022-04");
      const [row] = await db
        .select()
        .from(accountantPackages)
        .where(eq(accountantPackages.id, theirs.id));
      expect(row.status).toBe("building");
    });

    it("does not revive a ready package when marked failed late", async () => {
      const row = await insert(a, { period: "2022-05" });
      await markPackageFailed(a.orgId, row.id);
      const [still] = await listPackages(a.orgId, "2022-05");
      expect(still.status).toBe("ready");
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

describe("row-level security", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });

  afterAll(async () => {
    await teardown();
  });

  it("another organisation's scope sees no package or share, even asked by its id", async () => {
    const db = dbHolder.current;
    const a = await seedOrgWithUser(db, "rls-a");
    const b = await seedOrgWithUser(db, "rls-b");
    const pkg = await seedReadyPackage(db, a, { period: "2026-03" });
    const share = await orgScope(
      db,
      a.orgId,
    )((tx) =>
      createShare(
        { ...a, packageId: pkg.id, expiryDays: 7, maxDownloads: 3 },
        tx,
      ),
    );

    // The visitor's link opens without any account.
    const view = await getShareView(hashShareToken(share!.token));
    expect(view?.period).toBe("2026-03");

    // The queries name organisation A; only the scope of B hides its rows.
    await orgScope(
      db,
      b.orgId,
    )(async (tx) => {
      expect(await lib.listPackages(a.orgId, "2026-03", tx)).toEqual([]);
      expect(await lib.getPackageForDownload(a.orgId, pkg.id, tx)).toBeNull();
      expect(await lib.listLiveShares(a.orgId, "2026-03", tx)).toEqual({});
      expect(await lib.listShareEvents(a.orgId, pkg.id, tx)).toEqual([]);
    });
    expect(await listShareEvents(a.orgId, pkg.id)).toHaveLength(1);
  });
});
