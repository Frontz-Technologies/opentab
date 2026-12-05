import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export async function runBackupTool(
  step: string,
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  try {
    const { stdout } = await execute(command, args, {
      maxBuffer: 16 * 1024 * 1024,
      ...options,
    });
    return stdout;
  } catch (error) {
    // The original exception and stderr can include URLs with credentials.
    const code = (error as NodeJS.ErrnoException).code ?? "interrupted";
    throw new Error(`${step}: ${command} failed (${code})`);
  }
}

export function requiredBackupEnv(
  name: string,
  value: string | undefined,
): string {
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export function postgresToolConnection(url: URL) {
  const connection = new URL(url);
  const password =
    connection.searchParams.get("password") ??
    decodeURIComponent(connection.password);
  connection.searchParams.delete("password");
  connection.password = "";
  return {
    dsn: connection.toString(),
    env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) },
  };
}

export async function withBackupScratch<T>(
  run: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), "opentab-backup-"),
  );
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function backupSet(): string {
  const set = requiredBackupEnv("BACKUP_SET", process.env.BACKUP_SET);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(set)) {
    throw new Error("BACKUP_SET must be a short deployment identifier");
  }
  requiredBackupEnv("RESTIC_REPOSITORY", process.env.RESTIC_REPOSITORY);
  requiredBackupEnv("RESTIC_PASSWORD_FILE", process.env.RESTIC_PASSWORD_FILE);
  return set;
}

export function s3Uploads(bucketOverride?: string) {
  const endpoint = requiredBackupEnv("S3_ENDPOINT", process.env.S3_ENDPOINT);
  const bucket =
    bucketOverride ?? requiredBackupEnv("S3_BUCKET", process.env.S3_BUCKET);
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error("Recovery requires an S3 bucket name without a path");
  }
  const env = {
    ...process.env,
    RCLONE_CONFIG_UPLOADS_TYPE: "s3",
    RCLONE_CONFIG_UPLOADS_PROVIDER: "Other",
    RCLONE_CONFIG_UPLOADS_ENDPOINT: endpoint,
    RCLONE_CONFIG_UPLOADS_REGION: process.env.S3_REGION || "auto",
    RCLONE_CONFIG_UPLOADS_FORCE_PATH_STYLE:
      process.env.S3_FORCE_PATH_STYLE || "true",
    RCLONE_CONFIG_UPLOADS_ACCESS_KEY_ID: requiredBackupEnv(
      "S3_ACCESS_KEY_ID",
      process.env.S3_ACCESS_KEY_ID,
    ),
    RCLONE_CONFIG_UPLOADS_SECRET_ACCESS_KEY: requiredBackupEnv(
      "S3_SECRET_ACCESS_KEY",
      process.env.S3_SECRET_ACCESS_KEY,
    ),
  };
  return { root: `uploads:${bucket}`, env };
}
