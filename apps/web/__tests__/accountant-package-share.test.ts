import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages, activities } from "@opentab/db/schema";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";
import {
  DB_UTC_NOW,
  seedReadyPackage,
  setShareColumns,
} from "./helpers/share-fixture";

const { dbHolder, logCalls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  logCalls: [] as unknown[],
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => {
    const log = (...args: unknown[]) => logCalls.push(args);
    return { info: log, warn: log, error: log, debug: log };
  },
}));

import {
  attemptUnlock,
  claimDownload,
  createShare,
  getShareView,
  hashShareToken,
  listLiveShares,
  listShareEvents,
  releaseDownload,
  revokeShare,
  shareMatchesToken,
} from "@/lib/accountant-package";

describe("share links", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let a: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let b: Awaited<ReturnType<typeof seedOrgWithUser>>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    a = await seedOrgWithUser(db, "share-a");
    b = await seedOrgWithUser(db, "share-b");
  });

  afterAll(async () => {
    await teardown();
  });

  const input = (
    org: typeof a,
    packageId: string,
    over: Partial<{ expiryDays: number; maxDownloads: number }> = {},
  ) => ({
    orgId: org.orgId,
    userId: org.userId,
    packageId,
    expiryDays: 7,
    maxDownloads: 5,
    ...over,
  });

  async function rowOf(id: string) {
    const [r] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, id));
    return r;
  }

  it("stores only the token hash and a scrypt hash, and logs no secret", async () => {
    const pkg = await seedReadyPackage(db, a);
    const share = (await createShare(input(a, pkg.id), db))!;
    const row = await rowOf(pkg.id);

    expect(row.shareTokenHash).toBe(hashShareToken(share.token));
    expect(row.sharePasswordHash).not.toContain(share.password);
    expect(row.sharePasswordHash).toMatch(/:/);
    const dump = JSON.stringify(row);
    expect(dump).not.toContain(share.token);
    expect(dump).not.toContain(share.password);

    const events = await listShareEvents(a.orgId, pkg.id);
    expect(JSON.stringify(events)).not.toContain(share.token);
    expect(JSON.stringify(events)).not.toContain(share.password);
    expect(JSON.stringify(logCalls)).not.toContain(share.token);
    expect(JSON.stringify(logCalls)).not.toContain(share.password);
    expect(events.map((e) => e.type)).toContain(
      "accountant_package.share_created",
    );
  });

  it("caps the share expiry at the package's own expiry", async () => {
    const pkg = await seedReadyPackage(db, a);
    await setShareColumns(db, pkg.id, {
      expires_at: `${DB_UTC_NOW} + interval '2 days'`,
    });
    const share = (await createShare(
      input(a, pkg.id, { expiryDays: 30 }),
      db,
    ))!;
    const row = await rowOf(pkg.id);
    expect(share.expiresAt.getTime()).toBe(row.expiresAt!.getTime());
  });

  it("refuses to share a package that is not ready, expired or not found", async () => {
    const building = await seedReadyPackage(db, a, {
      status: "failed",
      filePath: null,
    });
    expect(await createShare(input(a, building.id), db)).toBeNull();

    const expired = await seedReadyPackage(db, a);
    await setShareColumns(db, expired.id, {
      expires_at: `${DB_UTC_NOW} - interval '1 minute'`,
    });
    expect(await createShare(input(a, expired.id), db)).toBeNull();
    expect(
      await createShare(input(a, "00000000-0000-4000-8000-000000000000"), db),
    ).toBeNull();
  });

  it("another org can not share, revoke, regenerate or match a package", async () => {
    const pkg = await seedReadyPackage(db, a);
    const share = (await createShare(input(a, pkg.id), db))!;
    const before = await rowOf(pkg.id);

    expect(await createShare(input(b, pkg.id), db)).toBeNull();
    expect(
      await revokeShare(
        {
          orgId: b.orgId,
          userId: b.userId,
          packageId: pkg.id,
        },
        db,
      ),
    ).toBe(false);
    expect(
      await shareMatchesToken(
        {
          orgId: b.orgId,
          packageId: pkg.id,
          token: share.token,
        },
        db,
      ),
    ).toBeNull();
    expect(await listShareEvents(b.orgId, pkg.id)).toEqual([]);

    const after = await rowOf(pkg.id);
    expect(after.shareTokenHash).toBe(before.shareTokenHash);
    expect(after.shareRevokedAt).toBeNull();
  });

  it("regenerating kills the old link and resets count, lock, revoke and expiry", async () => {
    const pkg = await seedReadyPackage(db, a);
    const first = (await createShare(
      input(a, pkg.id, { maxDownloads: 1, expiryDays: 1 }),
      db,
    ))!;
    expect(await claimDownload(hashShareToken(first.token))).not.toBeNull();
    expect((await rowOf(pkg.id)).shareAccessCount).toBe(1);
    for (let i = 0; i < 5; i++) await attemptUnlock(first.token, "nope");
    await revokeShare(
      { orgId: a.orgId, userId: a.userId, packageId: pkg.id },
      db,
    );

    const second = (await createShare(input(a, pkg.id), db))!;
    const row = await rowOf(pkg.id);
    expect(row.shareAccessCount).toBe(0);
    expect(row.shareExpiresAt!.getTime()).toBeGreaterThan(
      Date.now() + 6 * 86400_000,
    );
    expect(row.shareFailedAttempts).toBe(0);
    expect(row.shareLockedUntil).toBeNull();
    expect(row.shareRevokedAt).toBeNull();
    expect(second.token).not.toBe(first.token);

    expect((await attemptUnlock(first.token, first.password)).kind).toBe(
      "failed",
    );
    expect((await attemptUnlock(second.token, second.password)).kind).toBe(
      "unlocked",
    );
    expect(await claimDownload(hashShareToken(first.token))).toBeNull();
    expect(await claimDownload(hashShareToken(second.token))).not.toBeNull();
  });

  it("two parallel claims at the last allowed download give one", async () => {
    const pkg = await seedReadyPackage(db, a);
    const share = (await createShare(
      input(a, pkg.id, { maxDownloads: 1 }),
      db,
    ))!;
    const hash = hashShareToken(share.token);
    const results = await Promise.all([
      claimDownload(hash),
      claimDownload(hash),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await rowOf(pkg.id)).shareAccessCount).toBe(1);
  });

  it("gives a claimed download back, never below zero", async () => {
    const pkg = await seedReadyPackage(db, a);
    const share = (await createShare(input(a, pkg.id), db))!;
    const hash = hashShareToken(share.token);
    await claimDownload(hash);
    await releaseDownload(hash, pkg.id);
    await releaseDownload(hash, pkg.id);
    expect((await rowOf(pkg.id)).shareAccessCount).toBe(0);
  });

  it.each([
    ["revoked", { share_revoked_at: DB_UTC_NOW }],
    ["expired", { share_expires_at: `${DB_UTC_NOW} - interval '1 second'` }],
    ["package expired", { expires_at: `${DB_UTC_NOW} - interval '1 second'` }],
    ["used up", { share_access_count: "5" }],
    ["package failed", { status: `'failed'` }],
  ])("a %s link gives no download and no page data", async (_name, set) => {
    const pkg = await seedReadyPackage(db, a);
    const share = (await createShare(input(a, pkg.id), db))!;
    const hash = hashShareToken(share.token);
    expect(await getShareView(hash)).not.toBeNull();
    await setShareColumns(db, pkg.id, set);
    expect(await claimDownload(hash)).toBeNull();
    expect(await getShareView(hash)).toBeNull();
    // The right password reaches "gone", the wrong one looks like any wrong one.
    expect(await attemptUnlock(share.token, share.password)).toEqual({
      kind: "gone",
    });
    expect(await attemptUnlock(share.token, "wrong")).toEqual({
      kind: "failed",
    });
  });

  it("sets the share expiry from expiryDays, capped at the package expiry", async () => {
    const pkg = await seedReadyPackage(db, a);
    await createShare(input(a, pkg.id, { expiryDays: 7 }), db);
    const res = await db.execute(
      sql.raw(
        `SELECT extract(epoch FROM (share_expires_at - (now() AT TIME ZONE 'UTC'))) AS s FROM accountant_package WHERE id = '${pkg.id}'`,
      ),
    );
    const secs = Number((res.rows[0] as { s: string }).s);
    expect(secs).toBeGreaterThan(7 * 86400 - 60);
    expect(secs).toBeLessThanOrEqual(7 * 86400);
  });

  it("writes share_opened only for the right password on an active link", async () => {
    const pkg = await seedReadyPackage(db, a);
    const share = (await createShare(input(a, pkg.id), db))!;
    for (let i = 0; i < 4; i++) await attemptUnlock(share.token, "nope");
    expect((await listShareEvents(a.orgId, pkg.id)).map((e) => e.type)).toEqual(
      ["accountant_package.share_created"],
    );
    expect((await attemptUnlock(share.token, share.password)).kind).toBe(
      "unlocked",
    );
    expect(
      (
        await attemptUnlock(
          share.token,
          `  ${share.password}
`,
        )
      ).kind,
    ).toBe("unlocked");
    expect(
      (await listShareEvents(a.orgId, pkg.id)).map((e) => e.type).sort(),
    ).toEqual([
      "accountant_package.share_created",
      "accountant_package.share_opened",
      "accountant_package.share_opened",
    ]);
    await setShareColumns(db, pkg.id, { share_revoked_at: DB_UTC_NOW });
    expect((await attemptUnlock(share.token, share.password)).kind).toBe(
      "gone",
    );
    expect(
      (await listShareEvents(a.orgId, pkg.id)).filter(
        (e) => e.type === "accountant_package.share_opened",
      ),
    ).toHaveLength(2);
  });

  it("labels live shares by the database clock", async () => {
    const pkg = await seedReadyPackage(db, a, { period: "2025-11" });
    const share = (await createShare(input(a, pkg.id), db))!;
    expect(Object.keys(await listLiveShares(a.orgId, "2025-11"))).toEqual([
      pkg.id,
    ]);
    expect(await listLiveShares(b.orgId, "2025-11")).toEqual({});
    await setShareColumns(db, pkg.id, {
      share_expires_at: `${DB_UTC_NOW} - interval '1 second'`,
    });
    expect(await listLiveShares(a.orgId, "2025-11")).toEqual({});
    expect(share.token).toBeTruthy();
  });

  it("revoke is visible in the audit list and stops the link at once", async () => {
    const pkg = await seedReadyPackage(db, a);
    const share = (await createShare(input(a, pkg.id), db))!;
    expect(
      await revokeShare(
        {
          orgId: a.orgId,
          userId: a.userId,
          packageId: pkg.id,
        },
        db,
      ),
    ).toBe(true);
    expect(await claimDownload(hashShareToken(share.token))).toBeNull();
    const rows = await db
      .select()
      .from(activities)
      .where(eq(activities.entityId, pkg.id));
    expect(rows.map((r) => r.type)).toContain(
      "accountant_package.share_revoked",
    );
  });

  it("a package with a token hash needs a password hash (CHECK)", async () => {
    const pkg = await seedReadyPackage(db, a);
    await expect(
      setShareColumns(db, pkg.id, { share_token_hash: `'${"a".repeat(64)}'` }),
    ).rejects.toThrow();
  });
});
