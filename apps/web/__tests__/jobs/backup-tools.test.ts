import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backupSet,
  postgresToolConnection,
  runBackupTool,
  s3Uploads,
  withBackupScratch,
} from "@/lib/jobs/backup/tools";

afterEach(() => vi.unstubAllEnvs());

describe("backup tools", () => {
  it("passes the decoded database password only in the environment", () => {
    const url = new URL("postgres://qa:p%40ss@db/opentab?sslmode=require");
    const connection = postgresToolConnection(url);
    expect(connection.env.PGPASSWORD).toBe("p@ss");
    expect(connection.dsn).toBe("postgres://qa@db/opentab?sslmode=require");
    url.searchParams.set("password", "override");
    expect(postgresToolConnection(url)).toMatchObject({
      dsn: connection.dsn,
      env: { PGPASSWORD: "override" },
    });
  });

  it("removes staged files even when a tool fails", async () => {
    let staging = "";
    await expect(
      withBackupScratch(async (directory) => {
        staging = directory;
        await writeFile(join(directory, "fixture"), "receipt");
        throw new Error("failed backup");
      }),
    ).rejects.toThrow("failed backup");
    await expect(access(staging)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("returns stdout on success and omits command details from errors", async () => {
    expect(
      await runBackupTool("check", process.execPath, ["-p", "2+2"]),
    ).toMatch(/^4\s*$/);
    await expect(
      runBackupTool("check", process.execPath, [
        "-e",
        "console.error('sensitive fixture'); process.exit(9)",
      ]),
    ).rejects.toThrow(`check: ${process.execPath} failed (9)`);
  });

  it("requires a deployment identifier and repository configuration", () => {
    vi.stubEnv("BACKUP_SET", "../unsafe");
    expect(backupSet).toThrow("deployment identifier");
    vi.stubEnv("BACKUP_SET", "tenant-1");
    vi.stubEnv("RESTIC_REPOSITORY", "");
    expect(backupSet).toThrow("RESTIC_REPOSITORY is required");
    vi.stubEnv("RESTIC_REPOSITORY", "/repository");
    vi.stubEnv("RESTIC_PASSWORD_FILE", "/run/secrets/password");
    expect(backupSet()).toBe("tenant-1");
  });

  it("uses the supplied restore bucket and rejects paths", () => {
    vi.stubEnv("S3_ENDPOINT", "https://objects.example.test");
    vi.stubEnv("S3_BUCKET", "source");
    vi.stubEnv("S3_ACCESS_KEY_ID", "fixture");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "fixture");
    expect(s3Uploads().root).toBe("uploads:source");
    expect(s3Uploads("restored").root).toBe("uploads:restored");
    expect(() => s3Uploads("source/prefix")).toThrow("without a path");
  });
});
