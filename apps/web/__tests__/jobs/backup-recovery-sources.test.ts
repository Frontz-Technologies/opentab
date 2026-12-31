import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recoverBackup } from "@/lib/jobs/backup/recovery";
import { runBackupTool, withBackupScratch } from "@/lib/jobs/backup/tools";

vi.mock("@/lib/jobs/backup/tools", async (original) => ({
  ...(await original<typeof import("@/lib/jobs/backup/tools")>()),
  runBackupTool: vi.fn(),
}));

const run = vi.mocked(runBackupTool);
const id = "a".repeat(64);
const org = "11111111-1111-1111-1111-111111111111";
const attachment = {
  path: `${org}/expenses/22222222-2222-2222-2222-222222222222.pdf`,
  size: 3,
  sha256: null,
};
const sourceBytes = "abcd";
const sourceSha = createHash("sha256").update(sourceBytes).digest("hex");
const source = {
  path: `${org}/sources/${sourceSha}.pdf`,
  size: sourceBytes.length,
  sha256: sourceSha,
};
const upload = { ...source, path: `${org}/files/${sourceSha}.pdf` };
const contents = new Map([
  [upload.path, sourceBytes],
  [attachment.path, "pdf"],
  [source.path, sourceBytes],
]);
let references: { path: string; size: number; sha256: string | null }[];
let referenceQuery = "";
let manifestFiles: { path: string; size: number; sha256: string | null }[];
let hasSourceColumns = true;

beforeEach(() => {
  vi.stubEnv("BACKUP_SET", "tenant");
  vi.stubEnv("RESTIC_REPOSITORY", "/repo");
  vi.stubEnv("RESTIC_PASSWORD_FILE", "/password");
  vi.stubEnv("BACKUP_AGE_IDENTITY_FILE", "/identity");
  vi.stubEnv("BACKUP_RESTORE_DATABASE_URL", "postgres://db/recovered");
  vi.stubEnv("BACKUP_RESTORE_S3_BUCKET", "");
  references = [attachment, source];
  referenceQuery = "";
  manifestFiles = [attachment, source];
  hasSourceColumns = true;
  run.mockReset().mockImplementation(async (step, _command, args) => {
    switch (step) {
      case "Finding completed recovery points":
        return JSON.stringify([{ id, time: "2026-01-01" }]);
      case "Restoring recovery point": {
        const directory = args[args.indexOf("--target") + 1];
        for (const file of [attachment, source, upload]) {
          await mkdir(dirname(join(directory, "uploads", file.path)), {
            recursive: true,
          });
          await writeFile(
            join(directory, "uploads", file.path),
            contents.get(file.path) ?? "",
          );
        }
        await writeFile(
          join(directory, "manifest.json"),
          JSON.stringify({ version: 1, files: manifestFiles }),
        );
        return "";
      }
      case "Reading restored invoice data":
        return "invoice";
      case "Checking restored source file columns":
        return hasSourceColumns ? "t" : "f";
      case "Reading restored attachment references":
        referenceQuery = String(args[args.length - 1]);
        await writeFile(
          args[args.indexOf("--output") + 1],
          references.map((row) => JSON.stringify(row)).join("\n"),
        );
        return "";
      default:
        return "";
    }
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("recovery of source files", () => {
  it("restores a source file that inbound_document references", async () => {
    await withBackupScratch(async (directory) => {
      vi.stubEnv("BACKUP_RESTORE_UPLOADS_DIR", directory);
      await expect(recoverBackup({ drill: false })).resolves.toEqual({
        snapshot: id,
        files: 2,
      });
      expect(await readFile(join(directory, source.path), "utf8")).toBe(
        sourceBytes,
      );
    });
    expect(referenceQuery).toContain("public.inbound_document");
    expect(referenceQuery).toContain("public.expense_attachment");
  });

  it("restores the PDF of a bill, which only the file table names", async () => {
    references = [attachment, source, upload];
    manifestFiles = [attachment, source, upload];
    await withBackupScratch(async (directory) => {
      vi.stubEnv("BACKUP_RESTORE_UPLOADS_DIR", directory);
      await expect(recoverBackup({ drill: false })).resolves.toEqual({
        snapshot: id,
        files: 3,
      });
      expect(await readFile(join(directory, upload.path), "utf8")).toBe(
        sourceBytes,
      );
    });
    expect(referenceQuery).toContain("public.file");
  });

  it("fails when a restored source reference is missing from the manifest", async () => {
    references = [
      attachment,
      { ...source, path: `${org}/sources/${"d".repeat(64)}.pdf` },
    ];
    await expect(recoverBackup({ drill: true })).rejects.toThrow(
      "do not match",
    );
  });

  it("fails when a source in the manifest has no restored reference", async () => {
    references = [attachment];
    await expect(recoverBackup({ drill: true })).rejects.toThrow(
      "do not match",
    );
  });

  it("skips source files when restoring a snapshot from before they existed", async () => {
    hasSourceColumns = false;
    manifestFiles = [attachment];
    references = [attachment];
    await withBackupScratch(async (directory) => {
      vi.stubEnv("BACKUP_RESTORE_UPLOADS_DIR", directory);
      await expect(recoverBackup({ drill: false })).resolves.toEqual({
        snapshot: id,
        files: 1,
      });
    });
    expect(referenceQuery).not.toContain("inbound_document");
    expect(referenceQuery).toContain("public.expense_attachment");
  });
});
