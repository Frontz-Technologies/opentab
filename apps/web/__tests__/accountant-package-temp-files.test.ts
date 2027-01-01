import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { mkdtemp, rm, stat, utimes } from "fs/promises";
import { randomUUID } from "crypto";
import { tmpdir } from "os";
import { join } from "path";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages } from "@opentab/db/schema";
import {
  seedOrgWithUser,
  writeUpload,
} from "./helpers/accountant-package-fixture";
import { seedReadyPackage } from "./helpers/share-fixture";
import { orgScope } from "./helpers/org-scope";
import { systemRoleDb } from "./helpers/system-role-db";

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
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => systemRoleDb(dbHolder.current),
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { sweepOrgPackageTempFiles } from "@/lib/accountant-package";
import { system } from "@/lib/tenancy/system";

/** Every organisation the daily job names, each in its own scope. */
async function sweepStrayPackageTempFiles() {
  let removed = 0;
  for (const orgId of await system.orgsWithPackages()) {
    const inOrg = orgScope(dbHolder.current, orgId);
    removed += await sweepOrgPackageTempFiles(inOrg, orgId);
  }
  return removed;
}

const DAY_MS = 86_400_000;

describe("sweepStrayPackageTempFiles", () => {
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
    uploads = await mkdtemp(join(tmpdir(), "acc-pkg-tmp-"));
    process.env.UPLOADS_DIR = uploads;
    delete process.env.S3_ENDPOINT;
    orgA = await seedOrgWithUser(db, "tmp-a");
    orgB = await seedOrgWithUser(db, "tmp-b");
  });

  afterAll(async () => {
    await teardown();
    await rm(uploads, { recursive: true, force: true });
    if (previousUploads === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousUploads;
    if (previousS3 !== undefined) process.env.S3_ENDPOINT = previousS3;
  });

  beforeEach(async () => {
    await db.delete(accountantPackages);
    await rm(uploads, { recursive: true, force: true });
    await seedReadyPackage(db, orgA);
    await seedReadyPackage(db, orgB);
  });

  /** Writes a file under the org's packages folder, `ageDays` old. */
  async function write(orgId: string, name: string, ageDays: number) {
    const key = `${orgId}/packages/${name}`;
    await writeUpload(uploads, key, "x");
    const when = new Date(Date.now() - ageDays * DAY_MS);
    await utimes(join(uploads, key), when, when);
    return key;
  }
  const tmpName = () => `${randomUUID()}.zip.${randomUUID()}.tmp`;
  const exists = (key: string) =>
    stat(join(uploads, key)).then(
      () => true,
      () => false,
    );

  it("removes the temp file of a killed build older than a day", async () => {
    const stray = await write(orgA.orgId, tmpName(), 2);
    const strayB = await write(orgB.orgId, tmpName(), 5);

    expect(await sweepStrayPackageTempFiles()).toBe(2);

    expect(await exists(stray)).toBe(false);
    expect(await exists(strayB)).toBe(false);
  });

  it("keeps a temp file that is less than a day old", async () => {
    const fresh = await write(orgA.orgId, tmpName(), 0.5);
    expect(await sweepStrayPackageTempFiles()).toBe(0);
    expect(await exists(fresh)).toBe(true);
  });

  it("keeps ZIPs and every other file, however old", async () => {
    const keep = [
      await write(orgA.orgId, `${randomUUID()}.zip`, 40),
      await write(orgA.orgId, "notes.tmp", 40),
      await write(orgA.orgId, `${randomUUID()}.zip.tmp`, 40),
      await write(orgA.orgId, `${randomUUID()}.pdf.${randomUUID()}.tmp`, 40),
      await write(orgA.orgId, `x${randomUUID()}.zip.${randomUUID()}.tmp`, 40),
    ];
    expect(await sweepStrayPackageTempFiles()).toBe(0);
    for (const key of keep) expect(await exists(key)).toBe(true);
  });

  it("only looks in the packages folder of an org with packages", async () => {
    const elsewhere = [
      await write(orgA.orgId, `sub/${tmpName()}`, 5),
      `${orgA.orgId}/expenses/${tmpName()}`,
    ];
    await writeUpload(uploads, elsewhere[1], "x");
    const old = new Date(Date.now() - 5 * DAY_MS);
    await utimes(join(uploads, elsewhere[1]), old, old);

    // An org that never built a package is not scanned at all.
    const stranger = randomUUID();
    const strangerKey = await write(stranger, tmpName(), 5);

    expect(await sweepStrayPackageTempFiles()).toBe(0);
    for (const key of [...elsewhere, strangerKey]) {
      expect(await exists(key)).toBe(true);
    }
  });

  it("never deletes a file that a row points at", async () => {
    const name = tmpName();
    const key = await write(orgA.orgId, name, 5);
    await db.delete(accountantPackages);
    await seedReadyPackage(db, orgA, { filePath: key });

    expect(await sweepStrayPackageTempFiles()).toBe(0);
    expect(await exists(key)).toBe(true);
  });

  it("does nothing when an org has no packages folder yet", async () => {
    expect(await sweepStrayPackageTempFiles()).toBe(0);
  });
});
