import {
  mkdtempSync,
  mkdirSync,
  openSync,
  ftruncateSync,
  closeSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, s3 } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  s3: {
    listed: [] as { Key: string; Size: number }[],
    put: [] as string[],
  },
}));

vi.unmock("@/lib/storage/demo-org");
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
vi.mock("@/lib/storage/s3-client", () => ({
  BUCKET: "b",
  s3Client: {
    send: async (command: { input: { Key?: string; Prefix?: string } }) => {
      if ("Prefix" in command.input) {
        return {
          Contents: s3.listed.filter((o) =>
            o.Key.startsWith(command.input.Prefix!),
          ),
          IsTruncated: false,
        };
      }
      s3.put.push(command.input.Key!);
      return {};
    },
  },
}));

import {
  DEMO_UPLOAD_LIMIT_BYTES,
  StorageLimitError,
  orgStorageBytes,
  putFileStream,
} from "@/lib/storage";
import { forgetDemoFlags } from "@/lib/storage/put";
import { Readable } from "node:stream";
import {
  storeExpenseFile,
  storeFile,
  storeImportTempFile,
  storeSourceFile,
  storeTempFile,
} from "@/lib/expenses/file-storage";
import { createHash } from "node:crypto";
import { addFileToExpense } from "@/lib/expenses/expense-files";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

describe("what a demo organisation may store", () => {
  let teardown: () => Promise<void>;
  let db: TestDb;
  let demoOrg: string;
  let realOrg: string;
  let uploads: string;

  /** A stored file of `bytes` that takes no disk: a sparse file. */
  function sparse(orgId: string, rel: string, bytes: number) {
    const path = join(uploads, orgId, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    const fd = openSync(path, "w");
    ftruncateSync(fd, bytes);
    closeSync(fd);
  }
  const room = (left: number) => DEMO_UPLOAD_LIMIT_BYTES - left;
  const small = Buffer.from("%PDF-1.4 x".padEnd(100, " "));

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    demoOrg = await seedOrg(db, "limit-demo");
    realOrg = await seedOrg(db, "limit-real");
    await db
      .update(organisations)
      .set({ isDemo: true })
      .where(eq(organisations.id, demoOrg));
  });
  afterAll(async () => teardown());

  beforeEach(() => {
    uploads = mkdtempSync(join(tmpdir(), "uploads-"));
    vi.stubEnv("UPLOADS_DIR", uploads);
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "");
    vi.stubEnv("S3_ENDPOINT", "");
    forgetDemoFlags();
    s3.listed = [];
    s3.put = [];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(uploads, { recursive: true, force: true });
  });

  it("counts temp uploads that were never attached", async () => {
    sparse(demoOrg, "expenses/tmp/a.pdf", room(150));
    await expect(
      storeTempFile(demoOrg, "t1", small, "a.pdf"),
    ).resolves.toBeTruthy();
    await expect(
      storeTempFile(demoOrg, "t2", small, "b.pdf"),
    ).rejects.toBeInstanceOf(StorageLimitError);
  });

  it("counts import files", async () => {
    sparse(demoOrg, "imports/tmp/a.csv", room(150));
    await expect(
      storeImportTempFile(demoOrg, "i1", small, "a.csv"),
    ).resolves.toBeTruthy();
    await expect(
      storeImportTempFile(demoOrg, "i2", small, "b.csv"),
    ).rejects.toBeInstanceOf(StorageLimitError);
  });

  it("adds up temp, import and attachment files", async () => {
    sparse(demoOrg, "expenses/tmp/a.pdf", 30 * 1024 * 1024);
    sparse(demoOrg, "imports/tmp/b.csv", 30 * 1024 * 1024);
    sparse(demoOrg, "expenses/e1/c.pdf", room(60 * 1024 * 1024 + 150));
    expect(await orgStorageBytes(demoOrg)).toBe(room(150));
    await expect(
      storeTempFile(demoOrg, "t1", small, "a.pdf"),
    ).resolves.toBeTruthy();
    await expect(
      storeTempFile(demoOrg, "t2", small, "a.pdf"),
    ).rejects.toBeInstanceOf(StorageLimitError);
  });

  it("lets only one of two uploads at the same moment pass", async () => {
    sparse(demoOrg, "expenses/tmp/a.pdf", room(150));
    const results = await Promise.allSettled([
      storeTempFile(demoOrg, "t1", small, "a.pdf"),
      storeTempFile(demoOrg, "t2", small, "b.pdf"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(readdirSync(join(uploads, demoOrg, "expenses", "tmp"))).toHaveLength(
      2,
    );
  });

  it("never refuses an organisation that is not a demo one", async () => {
    sparse(realOrg, "expenses/tmp/a.pdf", DEMO_UPLOAD_LIMIT_BYTES * 2);
    await expect(
      storeTempFile(realOrg, "t1", small, "a.pdf"),
    ).resolves.toBeTruthy();
  });

  it("decides by the organisation alone, whatever the setting says", async () => {
    // The worker process has no DEMO_SAMPLE_DATA_ENABLED; the web one may differ.
    for (const setting of ["", "false", "true"]) {
      forgetDemoFlags();
      vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", setting);
      sparse(demoOrg, "sources/full.pdf", DEMO_UPLOAD_LIMIT_BYTES);
      await expect(
        storeTempFile(demoOrg, "t1", small, "a.pdf"),
      ).rejects.toBeInstanceOf(StorageLimitError);
    }
  });

  it("looks the organisation up once, not once per file", async () => {
    await storeTempFile(realOrg, "t1", small, "a.pdf");
    await db
      .update(organisations)
      .set({ isDemo: true })
      .where(eq(organisations.id, realOrg));
    try {
      sparse(realOrg, "sources/full.pdf", DEMO_UPLOAD_LIMIT_BYTES);
      await expect(
        storeTempFile(realOrg, "t2", small, "a.pdf"),
      ).resolves.toBeTruthy();
      forgetDemoFlags();
      await expect(
        storeTempFile(realOrg, "t3", small, "a.pdf"),
      ).rejects.toBeInstanceOf(StorageLimitError);
    } finally {
      await db
        .update(organisations)
        .set({ isDemo: false })
        .where(eq(organisations.id, realOrg));
    }
  });

  it("stops a stream at the room that is left and keeps no part of it", async () => {
    sparse(demoOrg, "sources/full.pdf", DEMO_UPLOAD_LIMIT_BYTES - 1000);
    const key = `${demoOrg}/packages/p1.zip`;
    const body = Readable.from([Buffer.alloc(600), Buffer.alloc(600)]);
    await expect(putFileStream(key, body)).rejects.toBeInstanceOf(
      StorageLimitError,
    );
    expect(await orgStorageBytes(demoOrg)).toBe(DEMO_UPLOAD_LIMIT_BYTES - 1000);
    const fits = Readable.from([Buffer.alloc(500)]);
    await putFileStream(`${demoOrg}/packages/p2.zip`, fits);
    expect(await orgStorageBytes(demoOrg)).toBe(DEMO_UPLOAD_LIMIT_BYTES - 500);
  });

  it("measures and refuses on S3 as well", async () => {
    vi.stubEnv("S3_ENDPOINT", "http://s3.test");
    s3.listed = [
      { Key: `${demoOrg}/expenses/tmp/a.pdf`, Size: room(150) },
      { Key: `${realOrg}/expenses/tmp/b.pdf`, Size: DEMO_UPLOAD_LIMIT_BYTES },
    ];
    expect(await orgStorageBytes(demoOrg)).toBe(room(150));
    await storeTempFile(demoOrg, "t1", small, "a.pdf");
    expect(s3.put).toEqual([`${demoOrg}/expenses/tmp/t1.pdf`]);
    s3.listed.push({ Key: `${demoOrg}/imports/tmp/i.csv`, Size: 100 });
    await expect(
      storeTempFile(demoOrg, "t2", small, "a.pdf"),
    ).rejects.toBeInstanceOf(StorageLimitError);
    expect(s3.put).toHaveLength(1);
  });

  it("tells the person adding a file to an expense", async () => {
    sparse(demoOrg, "sources/full.pdf", DEMO_UPLOAD_LIMIT_BYTES);
    const expense = await seedExpense(db, demoOrg);
    const result = await addFileToExpense(demoOrg, expense.id, {
      bytes: Buffer.from("%PDF-1.4 add"),
      name: "a.pdf",
    });
    expect(result).toEqual({ kind: "refused", code: "demoStorage" });
  });

  describe("every function that stores a file asks", () => {
    const sha = createHash("sha256").update(small).digest("hex");
    const stores: [string, (org: string) => Promise<unknown>][] = [
      ["storeFile", (o) => storeFile(o, "e1", small, "a.pdf")],
      ["storeSourceFile", (o) => storeSourceFile(o, sha, small, "a.pdf")],
      ["storeTempFile", (o) => storeTempFile(o, "t1", small, "a.pdf")],
      [
        "storeImportTempFile",
        (o) => storeImportTempFile(o, "i1", small, "a.csv"),
      ],
      [
        "storeExpenseFile",
        (o) => storeExpenseFile(o, "e1", "a1", small, "pdf"),
      ],
    ];
    it.each(stores)(
      "%s is refused for a full demo organisation, not for another",
      async (_name, store) => {
        sparse(demoOrg, "sources/full.pdf", DEMO_UPLOAD_LIMIT_BYTES);
        sparse(realOrg, "sources/full.pdf", DEMO_UPLOAD_LIMIT_BYTES);
        await expect(store(demoOrg)).rejects.toBeInstanceOf(StorageLimitError);
        await expect(store(realOrg)).resolves.toBeTruthy();
      },
    );

    it("and no code outside the storage module writes a file by itself", () => {
      const root = join(__dirname, "..");
      const hits: string[] = [];
      const walk = (dir: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (
            e.name === "node_modules" ||
            e.name === ".next" ||
            e.name === "__tests__"
          )
            continue;
          const path = join(dir, e.name);
          if (e.isDirectory()) walk(path);
          else if (/\.(ts|tsx)$/.test(e.name)) {
            const rel = path.slice(root.length + 1).replaceAll("\\", "/");
            // The backup archives are the operator's, not an organisation's files.
            if (
              rel.startsWith("lib/storage/") ||
              rel.startsWith("lib/jobs/backup/")
            )
              continue;
            const text = readFileSync(path, "utf8");
            if (/PutObjectCommand|writeFile\(|createWriteStream\(/.test(text))
              hits.push(rel);
          }
        }
      };
      for (const d of ["lib", "app", "components", "hooks"])
        walk(join(root, d));
      expect(hits).toEqual([]);
    });
  });
});
