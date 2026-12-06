import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, access } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

// The local backend only touches paths inside the uploads folder, whatever
// key or file name it is given.

const ORG = "org1";

let root: string;
let uploads: string;

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "opentab-local-backend-"));
  uploads = join(root, "uploads");
  await mkdir(join(uploads, ORG, "expenses", "tmp"), { recursive: true });
  vi.stubEnv("UPLOADS_DIR", uploads);
  vi.stubEnv("S3_ENDPOINT", "");
  vi.resetModules();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("resolveLocalPath", () => {
  it("resolves a key inside the uploads folder", async () => {
    const { resolveLocalPath } = await import("@/lib/storage");
    expect(resolveLocalPath(`${ORG}/expenses/a.pdf`)).toBe(
      join(uploads, ORG, "expenses", "a.pdf"),
    );
  });

  it.each(["../x", `${ORG}/../../x`, "", ".", "/etc/x", "a\0b"])(
    "throws for %j",
    async (key) => {
      const { resolveLocalPath } = await import("@/lib/storage");
      expect(() => resolveLocalPath(key)).toThrow("Invalid storage key");
    },
  );

  it("throws for an absolute path outside the uploads folder", async () => {
    const { resolveLocalPath } = await import("@/lib/storage");
    expect(() => resolveLocalPath(join(root, "outside.txt"))).toThrow();
  });
});

describe("file-storage (local backend) with keys outside the uploads folder", () => {
  it("does not read, delete or move files outside the uploads folder", async () => {
    const outside = join(root, "outside.txt");
    await writeFile(outside, "outside");
    const storage = await import("@/lib/expenses/file-storage");

    await expect(storage.getFile(`${ORG}/../../outside.txt`)).rejects.toThrow(
      "Invalid storage key",
    );
    await expect(
      storage.deleteTempFile(`${ORG}/expenses/tmp/../../../../outside.txt`),
    ).rejects.toThrow("Invalid storage key");
    await expect(
      storage.moveTempToExpense(`${ORG}/../../outside.txt`, ORG, "e1"),
    ).rejects.toThrow();
    expect(await exists(outside)).toBe(true);
  });

  it("moveTempToExpense only moves a temp file of the given org", async () => {
    const storage = await import("@/lib/expenses/file-storage");
    await mkdir(join(uploads, "org2", "expenses", "tmp"), { recursive: true });
    const foreign = join(uploads, "org2", "expenses", "tmp", "tmp_b.pdf");
    await writeFile(foreign, "b");
    await expect(
      storage.moveTempToExpense("org2/expenses/tmp/tmp_b.pdf", ORG, "e1"),
    ).rejects.toThrow();
    expect(await exists(foreign)).toBe(true);
  });
});

describe("stored extension", () => {
  it("is limited to a short lowercase alphanumeric string", async () => {
    const storage = await import("@/lib/expenses/file-storage");
    const buf = Buffer.from("x");

    expect(await storage.storeFile(ORG, "e1", buf, "Scan.PDF")).toBe(
      `${ORG}/expenses/e1.pdf`,
    );
    expect(await storage.storeFile(ORG, "e2", buf, "noextension")).toBe(
      `${ORG}/expenses/e2.bin`,
    );
    expect(await storage.storeFile(ORG, "e3", buf, "a.b/../../c")).toBe(
      `${ORG}/expenses/e3.bin`,
    );
    expect(await storage.storeTempFile(ORG, "tmp_1", buf, "a.p g")).toBe(
      `${ORG}/expenses/tmp/tmp_1.bin`,
    );
    expect(await storage.storeImportTempFile(ORG, "tmp_2", buf, "..\\x.")).toBe(
      `${ORG}/imports/tmp/tmp_2.bin`,
    );
    expect(await exists(join(root, "c"))).toBe(false);
  });
});

describe("import temp file round trip", () => {
  it("stores, reads back and deletes a CSV", async () => {
    const storage = await import("@/lib/expenses/file-storage");
    const key = await storage.storeImportTempFile(
      ORG,
      "tmp_3",
      Buffer.from("a,b\n1,2\n"),
      "contacts.csv",
    );
    expect(key).toBe(`${ORG}/imports/tmp/tmp_3.csv`);
    expect((await storage.getImportTempFile(key)).toString()).toBe(
      "a,b\n1,2\n",
    );
    await storage.deleteTempFile(key);
    expect(await exists(join(uploads, key))).toBe(false);
  });
});

describe("delete-expense-files payload", () => {
  it("still deletes the other files when a key has an older odd extension", async () => {
    const dir = join(uploads, ORG, "expenses");
    await writeFile(join(dir, "e1.IMG 12"), "x");
    await writeFile(join(dir, "e1.pdf"), "x");
    const { processDeleteExpenseFiles } =
      await import("@/lib/jobs/processors/delete-expense-files");
    await processDeleteExpenseFiles({
      orgId: ORG,
      expenseId: "e1",
      filePaths: [`${ORG}/expenses/e1.IMG 12`, `${ORG}/expenses/e1.pdf`],
    });
    expect(await exists(join(dir, "e1.IMG 12"))).toBe(false);
    expect(await exists(join(dir, "e1.pdf"))).toBe(false);
  });

  it.each([
    `${ORG}/../x`,
    `${ORG}suffix/expenses/a.pdf`,
    "org2/expenses/a.pdf",
    `${ORG}//a.pdf`,
  ])("rejects the key %j", async (filePath) => {
    const { processDeleteExpenseFiles } =
      await import("@/lib/jobs/processors/delete-expense-files");
    await expect(
      processDeleteExpenseFiles({
        orgId: ORG,
        expenseId: "e1",
        filePaths: [filePath],
      }),
    ).rejects.toThrow();
  });
});
