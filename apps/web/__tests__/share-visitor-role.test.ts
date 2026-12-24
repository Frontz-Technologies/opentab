import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, asRole, resetRole } from "@opentab/db/test-utils";
import { accountantPackages, activities } from "@opentab/db/schema";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";
import { seedReadyPackage } from "./helpers/share-fixture";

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
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
  claimDownload,
  createShare,
  getShareView,
  hashShareToken,
  recordShareEvent,
  releaseDownload,
  SHARE_EVENT,
} from "@/lib/accountant-package";
import { claimAttempt } from "@/lib/accountant-package/share-attempts";

// A visitor has no account: every call below runs as the app role, which sees
// nothing until the token has led to the owning organisation.
describe("share link visitor as opentab_app", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let alpha: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let beta: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let pkgA: string;
  let pkgB: string;
  let hashA: string;
  let hashB: string;

  async function shareOf(org: typeof alpha) {
    const pkg = await seedReadyPackage(db, org);
    const share = await createShare(
      {
        orgId: org.orgId,
        userId: org.userId,
        packageId: pkg.id,
        expiryDays: 7,
        maxDownloads: 5,
      },
      db,
    );
    return { id: pkg.id, hash: hashShareToken(share!.token) };
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    alpha = await seedOrgWithUser(db, "alpha");
    beta = await seedOrgWithUser(db, "beta");
    ({ id: pkgA, hash: hashA } = await shareOf(alpha));
    ({ id: pkgB, hash: hashB } = await shareOf(beta));
  });
  afterAll(() => teardown());
  beforeEach(() => asRole(db, "opentab_app"));
  afterEach(() => resetRole(db));

  // Reads as the owner, so the check does not depend on the policies under test.
  async function pkg(id: string) {
    await resetRole(db);
    const [r] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, id));
    return r;
  }

  it("shows the view of the organisation behind the token", async () => {
    expect((await getShareView(hashA))?.companyName).toBe("alpha");
    expect((await getShareView(hashB))?.companyName).toBe("beta");
  });

  it("counts a download on the package behind the token only", async () => {
    const claim = await claimDownload(hashA);
    expect(claim).toMatchObject({ id: pkgA, orgId: alpha.orgId });
    expect((await pkg(pkgA)).shareAccessCount).toBe(1);
    expect((await pkg(pkgB)).shareAccessCount).toBe(0);
    await asRole(db, "opentab_app");
    await releaseDownload(hashA, pkgA);
    expect((await pkg(pkgA)).shareAccessCount).toBe(0);
  });

  it("counts a password attempt on the package behind the token only", async () => {
    const claim = await claimAttempt(hashB);
    expect(claim).toMatchObject({ id: pkgB, orgId: beta.orgId });
    expect((await pkg(pkgB)).shareFailedAttempts).toBe(1);
    expect((await pkg(pkgA)).shareFailedAttempts).toBe(0);
  });

  it("answers null for an unknown token", async () => {
    const unknown = hashShareToken("B".repeat(43));
    expect(await getShareView(unknown)).toBeNull();
    expect(await claimDownload(unknown)).toBeNull();
    expect(await claimAttempt(unknown)).toBeNull();
  });

  it("writes the audit event into the organisation of the package", async () => {
    await recordShareEvent({
      orgId: alpha.orgId,
      packageId: pkgA,
      userId: null,
      type: SHARE_EVENT.OPENED,
    });
    await resetRole(db);
    const rows = await db
      .select()
      .from(activities)
      .where(eq(activities.entityId, pkgA));
    expect(
      rows.filter((r) => r.type === SHARE_EVENT.OPENED).map((r) => r.orgId),
    ).toEqual([alpha.orgId]);
  });

  it("cannot read a package without the token's organisation scope", async () => {
    await expect(db.select().from(accountantPackages)).rejects.toThrow();
  });
});
