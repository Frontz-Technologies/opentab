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
  path: `${org}/files/22222222-2222-2222-2222-222222222222.pdf`,
  size: 3,
  sha256: "c35b21d6ca39aa7cc3b79a705d989f1a6e88b99ab43988d74048799e3db926a3",
};
const bytes = "abcd";
const upload = {
  path: `${org}/files/${org}.pdf`,
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
const contents = new Map([
  [upload.path, bytes],
  [attachment.path, "pdf"],
]);
let references: { path: string; size: number; sha256: string | null }[];
let referenceQuery = "";
let manifestFiles: { path: string; size: number; sha256: string | null }[];

beforeEach(() => {
  vi.stubEnv("BACKUP_SET", "tenant");
  vi.stubEnv("RESTIC_REPOSITORY", "/repo");
  vi.stubEnv("RESTIC_PASSWORD_FILE", "/password");
  vi.stubEnv("BACKUP_AGE_IDENTITY_FILE", "/identity");
  vi.stubEnv("BACKUP_RESTORE_DATABASE_URL", "postgres://db/recovered");
  vi.stubEnv("BACKUP_RESTORE_S3_BUCKET", "");
  references = [attachment, upload];
  referenceQuery = "";
  manifestFiles = [attachment, upload];
  run.mockReset().mockImplementation(async (step, _command, args) => {
    switch (step) {
      case "Finding completed recovery points":
        return JSON.stringify([{ id, time: "2026-01-01" }]);
      case "Restoring recovery point": {
        const directory = args[args.indexOf("--target") + 1];
        for (const file of [attachment, upload]) {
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

describe("recovery of stored files", () => {
  it("restores the files the file table names, only those with bytes", async () => {
    await withBackupScratch(async (directory) => {
      vi.stubEnv("BACKUP_RESTORE_UPLOADS_DIR", directory);
      await expect(recoverBackup({ drill: false })).resolves.toEqual({
        snapshot: id,
        files: 2,
      });
      expect(await readFile(join(directory, upload.path), "utf8")).toBe(bytes);
    });
    expect(referenceQuery).toContain("public.file");
    expect(referenceQuery).toContain("stored_at is not null");
    expect(referenceQuery).not.toContain("inbox_item");
  });

  it("fails when a restored reference is missing from the manifest", async () => {
    references = [
      attachment,
      { ...upload, path: `${org}/files/22222222-${org.slice(9)}.pdf` },
    ];
    await expect(recoverBackup({ drill: true })).rejects.toThrow(
      "do not match",
    );
  });

  it("fails when a file in the manifest has no restored reference", async () => {
    references = [attachment];
    await expect(recoverBackup({ drill: true })).rejects.toThrow(
      "do not match",
    );
  });
});
