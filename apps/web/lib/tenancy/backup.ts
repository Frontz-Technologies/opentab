import { isNotNull, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { cleanQueryErrors, toQueryError } from "@opentab/db/query-error";
import { files as storedFiles } from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";

const log = createLogger("backup");

/** A stored file a backup must copy next to the dump. */
export type BackupFileRow = {
  path: string;
  size: number;
  sha256: string;
};

const BACKUP_ROLE = "opentab_backup";

/**
 * BACKUP_DATABASE_URL is used as is; else the system login or DATABASE_URL
 * switches to `opentab_backup`.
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

// The server's reason is in the cause, and only where it names no value.
const reasonOf = (err: unknown) => {
  const seen = toQueryError(err) as Error;
  return (seen.cause as Error | undefined)?.message ?? seen.message;
};

async function openSnapshot(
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
            { cause: toQueryError(err) },
          );
        }
      }
      let exported: { snapshot: string }[];
      let uploads: BackupFileRow[];
      try {
        await tx.execute(sql`set local row_security = off`);
        exported = (await tx.execute(
          sql`select pg_export_snapshot() as snapshot`,
        )) as unknown as { snapshot: string }[];
        // Must match recovery.ts restore-drill query. A row without bytes has
        // no object to copy.
        uploads = await tx
          .select({
            path: storedFiles.storageKey,
            size: storedFiles.size,
            sha256: storedFiles.sha256,
          })
          .from(storedFiles)
          .where(isNotNull(storedFiles.storedAt));
      } catch (err) {
        // Without BYPASSRLS this is a row-level security error, which a bare "Failed query" hides.
        log.error("backup could not read the database", {
          reason: reasonOf(err),
        });
        throw err;
      }
      await writeDump(exported[0].snapshot);
      return uploads;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * The dump runs while the snapshot is open, so it agrees with the file list. A
 * login that cannot skip RLS fails instead of listing nothing.
 */
export function withBackupSnapshot(
  writeDump: (snapshot: string) => Promise<void>,
): Promise<BackupFileRow[]> {
  return cleanQueryErrors(() => openSnapshot(writeDump));
}
