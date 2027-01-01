import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { mkdtemp, readdir, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { Job } from "bullmq";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages } from "@opentab/db/schema";
import {
  seedOrgWithUser,
  writeUpload,
} from "./helpers/accountant-package-fixture";
import { DB_UTC_NOW, seedReadyPackage } from "./helpers/share-fixture";
import { systemRoleDb } from "./helpers/system-role-db";

const { dbHolder, storage } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  // Every key handed to the delete, and the keys that must fail.
  storage: { deleted: [] as string[], failing: new Set<string>() },
}));

vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => systemRoleDb(dbHolder.current),
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return {
    ...actual,
    deleteStoredFile: async (key: string) => {
      storage.deleted.push(key);
      if (storage.failing.has(key)) throw new Error("storage unavailable");
      return actual.deleteStoredFile(key);
    },
  };
});

import {
  attemptUnlock,
  createShare,
  packageStorageKey,
} from "@/lib/accountant-package";
import { defineSystemJob } from "@/lib/jobs/define-job";
import { processExpirePackages } from "@/lib/worker/expire-packages";

/** The daily job as the worker runs it. */
const expirePackages = () =>
  defineSystemJob("expire-packages", processExpirePackages)({} as Job);

// A database-clock time in UTC. Typed as Date because the insert type has no
// SQL variant; Drizzle passes the SQL through as is.
const dbTime = (sign: "-" | "+", interval: string) =>
  sql.raw(`(${DB_UTC_NOW} ${sign} interval '${interval}')`) as unknown as Date;
const ago = (interval: string) => dbTime("-", interval);

describe("expirePackages", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let uploads: string;
  let orgA: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let orgB: Awaited<ReturnType<typeof seedOrgWithUser>>;
  const previousUploads = process.env.UPLOADS_DIR;
  const previousS3 = process.env.S3_ENDPOINT;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    uploads = await mkdtemp(join(tmpdir(), "acc-pkg-expire-"));
    process.env.UPLOADS_DIR = uploads;
    delete process.env.S3_ENDPOINT;
    orgA = await seedOrgWithUser(db, "expire-a");
    orgB = await seedOrgWithUser(db, "expire-b");
  });

  afterAll(async () => {
    await teardown();
    await rm(uploads, { recursive: true, force: true });
    if (previousUploads === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousUploads;
    if (previousS3 !== undefined) process.env.S3_ENDPOINT = previousS3;
  });

  beforeEach(async () => {
    storage.deleted.length = 0;
    storage.failing.clear();
    await db.delete(accountantPackages);
    await rm(uploads, { recursive: true, force: true });
  });

  /** A ready package with its ZIP written under its own key. */
  async function seedPackage(
    org: { orgId: string; userId: string },
    fields: Partial<typeof accountantPackages.$inferInsert> = {},
  ) {
    const pkg = await seedReadyPackage(db, org, {
      expiresAt: ago("2 days"),
      ...fields,
    });
    const key = packageStorageKey(org.orgId, pkg.id);
    await writeUpload(uploads, key, "zip");
    // Rows start with the key of their own ZIP unless a test says otherwise.
    if (!("filePath" in fields)) {
      await db
        .update(accountantPackages)
        .set({ filePath: key })
        .where(eq(accountantPackages.id, pkg.id));
    }
    return { id: pkg.id, key };
  }

  const exists = (key: string) =>
    stat(join(uploads, key)).then(
      () => true,
      () => false,
    );

  async function row(id: string) {
    const [r] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, id));
    return r;
  }

  async function files(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true }).catch(
        () => [],
      )) {
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else out.push(p.slice(uploads.length + 1).replaceAll("\\", "/"));
      }
    };
    await walk(uploads);
    return out.sort();
  }

  it("deletes the ZIP of a package past its end date and marks the row expired", async () => {
    const p = await seedPackage(orgA);
    const result = await expirePackages();
    expect(result).toEqual({ expired: 1, failed: 0 });
    expect(await exists(p.key)).toBe(false);
    const r = await row(p.id);
    expect(r.status).toBe("expired");
    expect(r.filePath).toBeNull();
    // Month and counts stay as history.
    expect(r.period).toBe("2026-03");
    expect(r.entryCount).toBe(3);
    expect(r.missingCount).toBe(0);
  });

  it("deletes nothing but the package ZIP: expense files, source files, other orgs and packages not yet due stay", async () => {
    const due = await seedPackage(orgA);
    const dueOtherOrg = await seedPackage(orgB);
    const notDue = await seedPackage(orgA, {
      expiresAt: dbTime("+", "3 days"),
    });
    const insideGrace = await seedPackage(orgA, { expiresAt: ago("12 hours") });
    const noEnd = await seedPackage(orgA, { expiresAt: null });
    const building = await seedPackage(orgA, {
      status: "building",
      period: "2026-04",
    });
    const failed = await seedPackage(orgA, { status: "failed" });
    const beside = [
      `${orgA.orgId}/expenses/receipt.pdf`,
      `${orgA.orgId}/expenses/tmp/upload.pdf`,
      `${orgA.orgId}/sources/mydata-1.xml`,
      `${orgA.orgId}/packages/${due.id}.zip.bak`,
      `${orgA.orgId}/packages/other.txt`,
      `${orgB.orgId}/expenses/receipt.pdf`,
      `${orgB.orgId}/sources/mail-1.eml`,
    ];
    for (const key of beside) await writeUpload(uploads, key, "keep");

    const before = await files();
    await expirePackages();
    const after = await files();

    expect(before.filter((f) => !after.includes(f))).toEqual(
      [due.key, dueOtherOrg.key].sort(),
    );
    for (const key of beside) expect(await exists(key)).toBe(true);
    for (const p of [notDue, insideGrace, noEnd, building, failed]) {
      expect(await exists(p.key)).toBe(true);
    }
    // The delete only ever saw the two package keys.
    expect(storage.deleted.sort()).toEqual([due.key, dueOtherOrg.key].sort());
    expect((await row(due.id)).status).toBe("expired");
    expect((await row(dueOtherOrg.id)).status).toBe("expired");
    expect((await row(notDue.id)).status).toBe("ready");
    expect((await row(insideGrace.id)).status).toBe("ready");
    expect((await row(noEnd.id)).status).toBe("ready");
    expect((await row(building.id)).status).toBe("building");
    expect((await row(failed.id)).status).toBe("failed");
  });

  describe("an unexpected file_path", () => {
    const own = (id: string) => `${orgA.orgId}/packages/${id}.zip`;
    const oddValues: Array<[string, (id: string) => string]> = [
      [
        "an expense file of the same org",
        () => `${orgA.orgId}/expenses/receipt.pdf`,
      ],
      [
        "a source file of the same org",
        () => `${orgA.orgId}/sources/mydata-1.xml`,
      ],
      [
        "the ZIP key of another organisation",
        () =>
          `${orgB.orgId}/packages/${"1".repeat(8)}-aaaa-bbbb-cccc-dddddddddddd.zip`,
      ],
      [
        "the right folder with another package id",
        () => `${orgA.orgId}/packages/other.zip`,
      ],
      ["a path that climbs out of the uploads folder", (id) => `../${own(id)}`],
      [
        "a climbing path inside the org folder",
        () => `${orgA.orgId}/packages/../expenses/receipt.pdf`,
      ],
      ["an absolute path", (id) => `/${own(id)}`],
      ["the key with a trailing slash", (id) => `${own(id)}/`],
      ["the key in upper case", (id) => own(id).toUpperCase()],
      ["an empty string", () => ""],
      ["a bare file name", () => "receipt.pdf"],
    ];

    it.each(oddValues)(
      "%s: nothing is deleted, the row is left as it is",
      async (_name, make) => {
        const p = await seedPackage(orgA, { filePath: "placeholder" });
        const odd = make(p.id);
        await db
          .update(accountantPackages)
          .set({ filePath: odd })
          .where(eq(accountantPackages.id, p.id));
        const beside = [
          `${orgA.orgId}/expenses/receipt.pdf`,
          `${orgA.orgId}/sources/mydata-1.xml`,
          `${orgA.orgId}/packages/other.zip`,
          "receipt.pdf",
        ];
        for (const key of beside) await writeUpload(uploads, key, "keep");
        const before = await files();

        const result = await expirePackages();

        expect(result).toEqual({ expired: 0, failed: 1 });
        expect(storage.deleted).toEqual([]);
        expect(await files()).toEqual(before);
        const r = await row(p.id);
        expect(r.status).toBe("ready");
        expect(r.filePath).toBe(odd);
      },
    );

    it("a ready row with no file path still ends expired, and only its own key is deleted", async () => {
      const p = await seedPackage(orgA, { filePath: null });
      await writeUpload(uploads, `${orgA.orgId}/expenses/receipt.pdf`, "keep");
      expect(await expirePackages()).toEqual({ expired: 1, failed: 0 });
      expect(storage.deleted).toEqual([p.key]);
      expect(await exists(`${orgA.orgId}/expenses/receipt.pdf`)).toBe(true);
      expect((await row(p.id)).status).toBe("expired");
    });
  });

  it("running twice gives the same result", async () => {
    const p = await seedPackage(orgA);
    expect(await expirePackages()).toEqual({ expired: 1, failed: 0 });
    const first = await row(p.id);
    expect(await expirePackages()).toEqual({ expired: 0, failed: 0 });
    expect(await row(p.id)).toEqual(first);
  });

  it("a ZIP that is already gone still ends as expired", async () => {
    const p = await seedPackage(orgA);
    await rm(join(uploads, p.key));
    expect(await expirePackages()).toEqual({ expired: 1, failed: 0 });
    expect((await row(p.id)).status).toBe("expired");
  });

  it("one storage error leaves that row ready, the others finish and the next run retries it", async () => {
    const bad = await seedPackage(orgA);
    const good = await seedPackage(orgB);
    storage.failing.add(bad.key);

    expect(await expirePackages()).toEqual({ expired: 1, failed: 1 });
    expect((await row(bad.id)).status).toBe("ready");
    expect((await row(bad.id)).filePath).toBe(bad.key);
    expect((await row(good.id)).status).toBe("expired");
    expect(await exists(bad.key)).toBe(true);

    storage.failing.clear();
    expect(await expirePackages()).toEqual({ expired: 1, failed: 0 });
    expect((await row(bad.id)).status).toBe("expired");
    expect(await exists(bad.key)).toBe(false);
  });

  it("a row that always fails does not starve the rows behind it", async () => {
    const count = 230;
    await db.insert(accountantPackages).values(
      Array.from({ length: count }, () => ({
        orgId: orgA.orgId,
        createdBy: orgA.userId,
        period: "2026-03",
        status: "ready",
        expiresAt: ago("3 days"),
      })),
    );
    const rows = await db.select().from(accountantPackages);
    const lowest = rows.map((r) => r.id).sort()[0];
    storage.failing.add(packageStorageKey(orgA.orgId, lowest));

    expect(await expirePackages()).toEqual({ expired: count - 1, failed: 1 });
    const left = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.status, "ready"));
    expect(left.map((r) => r.id)).toEqual([lowest]);
  });

  it("keeps the share hashes, so the old link says it has ended and not 'wrong password'", async () => {
    const p = await seedPackage(orgA);
    await db
      .update(accountantPackages)
      .set({ expiresAt: sql.raw(`(${DB_UTC_NOW} + interval '10 days')`) })
      .where(eq(accountantPackages.id, p.id));
    const share = await createShare(
      {
        orgId: orgA.orgId,
        userId: orgA.userId,
        packageId: p.id,
        expiryDays: 7,
        maxDownloads: 3,
      },
      db,
    );
    await db
      .update(accountantPackages)
      .set({ expiresAt: ago("2 days") })
      .where(eq(accountantPackages.id, p.id));

    await expirePackages();

    const r = await row(p.id);
    expect(r.status).toBe("expired");
    expect(r.shareTokenHash).not.toBeNull();
    expect(r.sharePasswordHash).not.toBeNull();
    expect(await attemptUnlock(share!.token, "WRONG-WRONG")).toEqual({
      kind: "failed",
    });
    expect(await attemptUnlock(share!.token, share!.password)).toEqual({
      kind: "gone",
    });
  });
});
