import { isNotNull, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { expenseAttachments, inboundDocuments } from "@opentab/db/schema";

/** A stored file a backup must copy next to the dump. */
export type BackupFileRow = {
  path: string;
  size: number;
  sha256: string | null;
};

/**
 * The login the dump and the file list run as: DATABASE_URL, as before.
 * Enforcement PR E1 gives the backup its own login.
 */
export function backupDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return url;
}

let pool: Db | undefined;

/**
 * Opens a repeatable-read snapshot, lists every stored file and calls
 * `writeDump` with the snapshot id while it is open, so the dump and the file
 * list agree. Only the backup code may use it (ESLint).
 */
export async function withBackupSnapshot(
  writeDump: (snapshot: string) => Promise<void>,
): Promise<BackupFileRow[]> {
  pool ??= createDb(backupDatabaseUrl());
  return pool.transaction(
    async (tx) => {
      const exported = (await tx.execute(
        sql`select pg_export_snapshot() as snapshot`,
      )) as unknown as { snapshot: string }[];
      const files = await tx
        .selectDistinct({
          path: expenseAttachments.filePath,
          size: expenseAttachments.fileSize,
          sha256: expenseAttachments.fileHash,
        })
        .from(expenseAttachments);
      // Content-hash keys may also be attachments; list each key once,
      // attachment row first. Must match recovery.ts restore-drill query.
      const sources = await tx
        .selectDistinct({
          path: sql<string>`${inboundDocuments.filePath}`,
          size: sql<number>`coalesce(${inboundDocuments.fileSize}, 0)`,
          sha256: inboundDocuments.contentSha256,
        })
        .from(inboundDocuments)
        .where(isNotNull(inboundDocuments.filePath));
      await writeDump(exported[0].snapshot);
      return [...files, ...sources];
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
