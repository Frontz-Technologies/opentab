import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages, activities } from "@opentab/db/schema";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";
import {
  DB_UTC_NOW,
  seedReadyPackage,
  setShareColumns,
} from "./helpers/share-fixture";

const { dbHolder, verifySpy } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  verifySpy: vi.fn(),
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
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("better-auth/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("better-auth/crypto")>();
  return {
    ...actual,
    verifyPassword: (args: { hash: string; password: string }) => {
      verifySpy(args.password);
      return actual.verifyPassword(args);
    },
  };
});

import {
  attemptUnlock,
  createShare,
  hashShareToken,
} from "@/lib/accountant-package";
import { claimAttempt } from "@/lib/accountant-package/share-attempts";

describe("share password attempts", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let packageId: string;
  let token: string;
  let password: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    org = await seedOrgWithUser(db, "attempts");
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(async () => {
    verifySpy.mockClear();
    const pkg = await seedReadyPackage(db, org);
    packageId = pkg.id;
    const share = await createShare(
      {
        orgId: org.orgId,
        userId: org.userId,
        packageId,
        expiryDays: 7,
        maxDownloads: 5,
      },
      db,
    );
    token = share!.token;
    password = share!.password;
  });

  async function row() {
    const [r] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, packageId));
    return r;
  }

  const wrong = (n = 1) =>
    Promise.all(
      Array.from({ length: n }, () => attemptUnlock(token, "WRONG-WRONG")),
    );

  it.each([1, 2, 3, 4])("counts wrong attempt %i without a lock", async (n) => {
    for (let i = 0; i < n; i++) await attemptUnlock(token, "nope");
    const r = await row();
    expect(r.shareFailedAttempts).toBe(n);
    expect(r.shareLockedUntil).toBeNull();
  });

  it("locks on the fifth wrong attempt and audits one share_locked", async () => {
    for (let i = 0; i < 5; i++) await attemptUnlock(token, "nope");
    const r = await row();
    expect(r.shareFailedAttempts).toBe(5);
    expect(r.shareLockedUntil).not.toBeNull();
    const locked = await db
      .select()
      .from(activities)
      .where(eq(activities.type, "accountant_package.share_locked"));
    expect(locked.filter((a) => a.entityId === packageId)).toHaveLength(1);
  });

  it("refuses the right password while locked, without checking it", async () => {
    for (let i = 0; i < 5; i++) await attemptUnlock(token, "nope");
    verifySpy.mockClear();
    expect(await attemptUnlock(token, password)).toEqual({ kind: "failed" });
    expect(verifySpy).not.toHaveBeenCalled();
  });

  it("restarts the count at one when the lock has ended", async () => {
    for (let i = 0; i < 5; i++) await attemptUnlock(token, "nope");
    await setShareColumns(db, packageId, {
      share_locked_until: `${DB_UTC_NOW} - interval '1 second'`,
    });
    await attemptUnlock(token, "nope");
    const r = await row();
    expect(r.shareFailedAttempts).toBe(1);
    expect(r.shareLockedUntil).toBeNull();
  });

  it("accepts the right password after the lock has ended", async () => {
    for (let i = 0; i < 5; i++) await attemptUnlock(token, "nope");
    await setShareColumns(db, packageId, {
      share_locked_until: `${DB_UTC_NOW} - interval '1 second'`,
    });
    expect((await attemptUnlock(token, password)).kind).toBe("unlocked");
  });

  it("a right password resets the count", async () => {
    await wrong(3);
    expect((await attemptUnlock(token, password)).kind).toBe("unlocked");
    expect((await row()).shareFailedAttempts).toBe(0);
  });

  it("a right fifth attempt succeeds and clears the lock it set", async () => {
    await wrong(4);
    expect((await attemptUnlock(token, password)).kind).toBe("unlocked");
    const r = await row();
    expect(r.shareFailedAttempts).toBe(0);
    expect(r.shareLockedUntil).toBeNull();
  });

  it("200 parallel wrong posts run at most 5 password checks", async () => {
    await wrong(200);
    expect(verifySpy.mock.calls.length).toBeLessThanOrEqual(5);
    expect((await row()).shareLockedUntil).not.toBeNull();
  });

  it("an unknown or malformed token runs no check and counts nothing", async () => {
    const unknown = "B".repeat(43);
    expect(await attemptUnlock(unknown, "x")).toEqual({ kind: "failed" });
    expect(await attemptUnlock("short", "x")).toEqual({ kind: "failed" });
    expect(await attemptUnlock("%2e%2e".repeat(8), "x")).toEqual({
      kind: "failed",
    });
    expect(verifySpy).not.toHaveBeenCalled();
    expect(await claimAttempt(hashShareToken(unknown))).toBeNull();
    expect((await row()).shareFailedAttempts).toBe(0);
  });

  it("an expired link still counts attempts and answers 'gone' only to the right password", async () => {
    await setShareColumns(db, packageId, {
      share_expires_at: `${DB_UTC_NOW} - interval '1 minute'`,
    });
    expect(await attemptUnlock(token, "nope")).toEqual({ kind: "failed" });
    expect((await row()).shareFailedAttempts).toBe(1);
    expect(await attemptUnlock(token, password)).toEqual({ kind: "gone" });
  });

  it("does not depend on the database session time zone", async () => {
    await db.execute(sql.raw("SET TIME ZONE 'America/Los_Angeles'"));
    try {
      expect((await attemptUnlock(token, password)).kind).toBe("unlocked");
      for (let i = 0; i < 5; i++) await attemptUnlock(token, "nope");
      expect(await attemptUnlock(token, password)).toEqual({ kind: "failed" });
      await setShareColumns(db, packageId, {
        share_locked_until: `${DB_UTC_NOW} - interval '1 second'`,
      });
      expect((await attemptUnlock(token, password)).kind).toBe("unlocked");
    } finally {
      await db.execute(sql.raw("SET TIME ZONE 'UTC'"));
    }
  });
});
