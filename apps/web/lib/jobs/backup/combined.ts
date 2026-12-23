import { copyFile, mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withBackupSnapshot } from "@/lib/tenancy/backup";
import {
  parseBackupManifest,
  verifyAttachment,
  type BackupManifest,
} from "./manifest";
import { pruneRecoveryPoints, saveRecoveryPoint } from "./repository";
import {
  backupSet,
  requiredBackupEnv,
  runBackupTool,
  s3Uploads,
  withBackupScratch,
} from "./tools";

async function stageUploads(directory: string, manifest: BackupManifest) {
  const uploads = join(directory, "uploads");
  await mkdir(uploads);
  if (process.env.S3_ENDPOINT) {
    const source = s3Uploads();
    if (manifest.files.length) {
      const keys = join(directory, "attachment-keys.txt");
      await writeFile(
        keys,
        manifest.files.map(({ path }) => path).join("\n") + "\n",
      );
      await runBackupTool(
        "Copying S3 attachments",
        "rclone",
        ["copy", source.root, uploads, "--files-from-raw", keys],
        { env: source.env },
      );
    }
  } else {
    const source = await realpath(
      requiredBackupEnv("UPLOADS_DIR", process.env.UPLOADS_DIR),
    );
    for (const file of manifest.files) {
      const path = join(source, file.path);
      if ((await realpath(path)) !== path) {
        throw new Error(`Attachment traverses a symlink: ${file.path}`);
      }
      const target = join(uploads, file.path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(path, target);
    }
  }
  // rclone may skip a path that vanished before listing it. Validate every
  // reference even when the copy command completed successfully.
  for (const file of manifest.files) await verifyAttachment(uploads, file);
}

export async function processCombinedBackup(
  writeDump: (destination: string, snapshot: string) => Promise<void>,
) {
  const set = backupSet();
  return withBackupScratch(async (directory) => {
    const stored = await withBackupSnapshot((snapshot) =>
      writeDump(join(directory, "database.dump.age"), snapshot),
    );
    const byPath = new Map<
      string,
      { path: string; size: number; sha256: string | null }
    >();
    for (const file of stored) {
      if (!byPath.has(file.path)) byPath.set(file.path, file);
    }
    const manifest = parseBackupManifest({
      version: 1,
      files: [...byPath.values()].map((file) => ({
        ...file,
        sha256: file.sha256 || null,
      })),
    });

    await stageUploads(directory, manifest);
    await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
    const snapshot = await saveRecoveryPoint(directory, set);
    await pruneRecoveryPoints(set);
    return { key: snapshot };
  });
}
