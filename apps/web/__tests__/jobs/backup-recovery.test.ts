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
const file = {
  path: "11111111-1111-1111-1111-111111111111/files/22222222-2222-2222-2222-222222222222.pdf",
  size: 3,
  sha256: "c35b21d6ca39aa7cc3b79a705d989f1a6e88b99ab43988d74048799e3db926a3",
};
let references: (typeof file)[];

beforeEach(() => {
  vi.stubEnv("BACKUP_SET", "tenant");
  vi.stubEnv("RESTIC_REPOSITORY", "/repo");
  vi.stubEnv("RESTIC_PASSWORD_FILE", "/password");
  vi.stubEnv("BACKUP_AGE_IDENTITY_FILE", "/identity");
  vi.stubEnv("BACKUP_RESTORE_DATABASE_URL", "postgres://db/recovered");
  vi.stubEnv("BACKUP_RESTORE_S3_BUCKET", "");
  references = [file];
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
        return "invoice";
      case "Reading restored attachment references":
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

describe("recovery", () => {
  it("copies verified files into the fresh destination", async () => {
    await withBackupScratch(async (directory) => {
      vi.stubEnv("BACKUP_RESTORE_UPLOADS_DIR", directory);
      await expect(recoverBackup({ drill: false })).resolves.toEqual({
        snapshot: id,
        files: 1,
      });
      expect(await readFile(join(directory, file.path), "utf8")).toBe("pdf");
      await expect(recoverBackup({ drill: false })).rejects.toThrow(
        "directory is not empty",
      );
      expect(
        run.mock.calls.filter((call) => call[1] === "createdb"),
      ).toHaveLength(1);
    });
  });

  it("drops the throwaway database after reference validation fails", async () => {
    references = [];
    await expect(recoverBackup({ drill: true })).rejects.toThrow(
      "do not match",
    );
    const creation = run.mock.calls.find((call) => call[1] === "createdb");
    expect(creation?.[2].at(-1)).toMatch(/^opentab_drill_/);
    expect(run.mock.calls.at(-1)?.slice(1, 3)).toEqual([
      "dropdb",
      creation?.[2],
    ]);
  });

  it.each(["postgres://db/postgres", "postgres://db/fresh?dbname=existing"])(
    "rejects unsafe restore destinations before invoking tools: %s",
    async (url) => {
      vi.stubEnv("BACKUP_RESTORE_DATABASE_URL", url);
      await expect(recoverBackup({ drill: false })).rejects.toThrow();
      expect(run).not.toHaveBeenCalled();
    },
  );
});
