import { isNotNull, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  expenseAttachments,
  files as storedFiles,
  inboundDocuments,
} from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";

const log = createLogger("backup");

/** A stored file a backup must copy next to the dump. */
export type BackupFileRow = {
  path: string;
  size: number;
  sha256: string | null;
};

const BACKUP_ROLE = "opentab_backup";

/**
 * The login the dump and the file list use, and the role they switch to.
 * BACKUP_DATABASE_URL is used as it is (a login that can read everything).
 * Otherwise the system login (or DATABASE_URL) switches to `opentab_backup`.
 */
export function backupConnection(): { url: string; role?: string } {
  const own = process.env.BACKUP_DATABASE_URL;
  if (own) return { url: own };
  const url = process.env.SYSTEM_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "BACKUP_DATABASE_URL is not set, and neither are SYSTEM_DATABASE_URL and DATABASE_URL",
    );
  }
  return { url, role: BACKUP_ROLE };
}

let pool: Db | undefined;

// drizzle's own message is only "Failed query: ..."; the server's reason is in the cause.
const reasonOf = (err: unknown) =>
  ((err as Error).cause as Error | undefined)?.message ??
  (err as Error).message;

/**
 * Opens a repeatable-read snapshot as the backup role, with row-level security off so that a
 * login that cannot skip it fails instead of listing nothing. Lists every stored file and calls
 * `writeDump` with the snapshot id while it is open, so the dump and the file
 * list agree. Only the backup code may use it (ESLint).
 */
export async function withBackupSnapshot(
  writeDump: (snapshot: string) => Promise<void>,
): Promise<BackupFileRow[]> {
  const { url, role } = backupConnection();
  pool ??= createDb(url);
  return pool.transaction(
    async (tx) => {
      if (role) {
        try {
          await tx.execute(sql`set local role ${sql.identifier(role)}`);
        } catch (err) {
          log.error("backup role switch refused", {
            role,
            reason: reasonOf(err),
          });
          throw new Error(
            `The backup login may not switch to ${role}. Make SYSTEM_DATABASE_URL a login that is a member of opentab_system, or set BACKUP_DATABASE_URL.`,
            { cause: err },
          );
        }
      }
      let exported: { snapshot: string }[];
      let files: BackupFileRow[];
      let sources: BackupFileRow[];
      let uploads: BackupFileRow[];
      try {
        await tx.execute(sql`set local row_security = off`);
        exported = (await tx.execute(
          sql`select pg_export_snapshot() as snapshot`,
        )) as unknown as { snapshot: string }[];
        files = await tx
          .selectDistinct({
            path: expenseAttachments.filePath,
            size: expenseAttachments.fileSize,
            sha256: expenseAttachments.fileHash,
          })
          .from(expenseAttachments);
        // Content-hash keys may also be attachments; list each key once,
        // attachment row first. Must match recovery.ts restore-drill query.
        sources = await tx
          .selectDistinct({
            path: sql<string>`${inboundDocuments.filePath}`,
            size: sql<number>`coalesce(${inboundDocuments.fileSize}, 0)`,
            sha256: inboundDocuments.contentSha256,
          })
          .from(inboundDocuments)
          .where(isNotNull(inboundDocuments.filePath));
        // The files of bills and sales; a key may repeat one above.
        uploads = await tx
          .selectDistinct({
            path: storedFiles.storageKey,
            size: storedFiles.size,
            sha256: storedFiles.sha256,
          })
          .from(storedFiles);
      } catch (err) {
        // Without BYPASSRLS this is a row-level security error, which a bare "Failed query" hides.
        log.error("backup could not read the database", {
          reason: reasonOf(err),
        });
        throw err;
      }
      await writeDump(exported[0].snapshot);
      return [...files, ...sources, ...uploads];
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
