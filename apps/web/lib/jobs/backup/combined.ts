import { copyFile, mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expenseAttachments, inboundDocuments } from "@opentab/db/schema";
import { isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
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
    const manifest = await db.transaction(
      async (tx) => {
        const [row] = await tx.execute<{ snapshot: string }>(
          sql`select pg_export_snapshot() as snapshot`,
        );
        const files = await tx
          .selectDistinct({
            path: expenseAttachments.filePath,
            size: expenseAttachments.fileSize,
            sha256: expenseAttachments.fileHash,
          })
          .from(expenseAttachments);
        // Source documents (keyed by content hash) are often also referenced
        // by an attachment; list each key once, attachment row first. This
        // must match the restore-drill query in recovery.ts.
        const sources = await tx
          .selectDistinct({
            path: sql<string>`${inboundDocuments.filePath}`,
            size: sql<number>`coalesce(${inboundDocuments.fileSize}, 0)`,
            sha256: inboundDocuments.contentSha256,
          })
          .from(inboundDocuments)
          .where(isNotNull(inboundDocuments.filePath));
        const byPath = new Map<
          string,
          { path: string; size: number; sha256: string | null }
        >();
        for (const file of [...files, ...sources]) {
          if (!byPath.has(file.path)) byPath.set(file.path, file);
        }
        const manifest = parseBackupManifest({
          version: 1,
          files: [...byPath.values()].map((file) => ({
            ...file,
            sha256: file.sha256 || null,
          })),
        });
        await writeDump(join(directory, "database.dump.age"), row.snapshot);
        return manifest;
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );

    await stageUploads(directory, manifest);
    await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
    const snapshot = await saveRecoveryPoint(directory, set);
    await pruneRecoveryPoints(set);
    return { key: snapshot };
  });
}
