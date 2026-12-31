import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { sql } from "drizzle-orm";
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
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents } from "@opentab/db/schema";
import {
  recoverBackup,
  RESTORED_INVOICE_QUERY,
} from "@/lib/jobs/backup/recovery";
import { runBackupTool, withBackupScratch } from "@/lib/jobs/backup/tools";
import { seedOrg } from "../helpers/documents-fixtures";
import { seedSaleDocument } from "../helpers/sale-document-fixtures";

vi.mock("@/lib/jobs/backup/tools", async (original) => ({
  ...(await original<typeof import("@/lib/jobs/backup/tools")>()),
  runBackupTool: vi.fn(),
}));

const run = vi.mocked(runBackupTool);
const id = "a".repeat(64);
const file = {
  path: "11111111-1111-1111-1111-111111111111/files/22222222-2222-2222-2222-222222222222.pdf",
  size: 3,
  sha256: "c35b21d6ca39aa7cc3b79a705d989f1a6e88b99ab43988d74048799e3db926a3",
};
let invoiceRow = "invoice";
let invoiceQuery = "";

beforeEach(() => {
  vi.stubEnv("BACKUP_SET", "tenant");
  vi.stubEnv("RESTIC_REPOSITORY", "/repo");
  vi.stubEnv("RESTIC_PASSWORD_FILE", "/password");
  vi.stubEnv("BACKUP_AGE_IDENTITY_FILE", "/identity");
  vi.stubEnv("BACKUP_RESTORE_DATABASE_URL", "postgres://db/recovered");
  vi.stubEnv("BACKUP_RESTORE_S3_BUCKET", "");
  invoiceRow = "invoice";
  invoiceQuery = "";
  run.mockReset().mockImplementation(async (step, _command, args) => {
    switch (step) {
      case "Finding completed recovery points":
        return JSON.stringify([{ id, time: "2026-01-01" }]);
      case "Restoring recovery point": {
        const directory = args[args.indexOf("--target") + 1];
        await mkdir(dirname(join(directory, "uploads", file.path)), {
          recursive: true,
        });
        await writeFile(join(directory, "uploads", file.path), "pdf");
        await writeFile(
          join(directory, "manifest.json"),
          JSON.stringify({ version: 1, files: [file] }),
        );
        return "";
      }
      case "Reading restored invoice data":
        invoiceQuery = String(args[args.length - 1]);
        return invoiceRow;
      case "Reading restored attachment references":
        await writeFile(
          args[args.indexOf("--output") + 1],
          JSON.stringify(file),
        );
        return "";
      default:
        return "";
    }
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("recovery of invoice data", () => {
  it("reads the invoices from public.document", async () => {
    await withBackupScratch(async (directory) => {
      vi.stubEnv("BACKUP_RESTORE_UPLOADS_DIR", directory);
      await expect(recoverBackup({ drill: false })).resolves.toEqual({
        snapshot: id,
        files: 1,
      });
    });
    expect(invoiceQuery).toBe(RESTORED_INVOICE_QUERY);
  });

  it("still fails a drill that finds no invoices", async () => {
    invoiceRow = "";
    await expect(recoverBackup({ drill: true })).rejects.toThrow(
      "Restore drill found no invoices",
    );
  });
});

describe("the query on the real tables", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
  });
  beforeEach(async () => {
    await db.delete(documents);
  });
  afterAll(async () => {
    await teardown();
  });

  it("finds an invoice", async () => {
    const orgId = await seedOrg(db, "doc-only");
    await seedSaleDocument(db, orgId);
    const rows = await db.execute(sql.raw(RESTORED_INVOICE_QUERY));
    expect(rows.rows).toHaveLength(1);
    expect(Object.values(rows.rows[0]).at(-1)).toBe("124.00");
  });

  it("finds no row without one", async () => {
    const rows = await db.execute(sql.raw(RESTORED_INVOICE_QUERY));
    expect(rows.rows).toHaveLength(0);
  });
});
