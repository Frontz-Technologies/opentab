import { and, asc, eq, gt, sql } from "drizzle-orm";
import {
  accountantPackages,
  ACCOUNTANT_PACKAGE_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { deleteStoredFile } from "@/lib/storage";
import { dbNow } from "./share-clock";
import { packageStorageKey } from "./storage-key";

const log = createLogger("accountant-package-expire");

/**
 * Grace keeps a download claimed just before the end date from losing its file,
 * and absorbs clock differences.
 */
export const EXPIRY_GRACE_HOURS = 24;

const PAGE_SIZE = 100;

export interface ExpireResult {
  /** Rows marked `expired` (their ZIP is gone). */
  expired: number;
  /** Rows left `ready` because the storage delete failed or the path was unexpected. */
  failed: number;
}

/**
 * Expires `ready` packages past `EXPIRY_GRACE_HOURS`: delete the ZIP, mark the
 * row `expired`, clear its file path. Month, counts, share hashes stay. Deletes
 * only the key from the row's org id and package id, never the stored
 * `file_path`; foreign paths are logged and left alone. File goes before the
 * row, so a crash leaves a `ready` row the next run finishes. Safe to run twice
 * and in parallel; each row has its own try/catch, so one failing row does not
 * block the rest.
 */
export async function expirePackages(): Promise<ExpireResult> {
  const result: ExpireResult = { expired: 0, failed: 0 };
  let lastId: string | null = null;

  for (;;) {
    const rows: { id: string; orgId: string; filePath: string | null }[] =
      await db
        .select({
          id: accountantPackages.id,
          orgId: accountantPackages.orgId,
          filePath: accountantPackages.filePath,
        })
        // System job over all orgs: every key and update below is built
        // from the row's own orgId.
        .from(accountantPackages)
        .where(
          and(
            eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.READY),
            sql`${accountantPackages.expiresAt} < ${dbNow} - make_interval(hours => ${EXPIRY_GRACE_HOURS})`,
            lastId === null ? undefined : gt(accountantPackages.id, lastId),
          ),
        )
        .orderBy(asc(accountantPackages.id))
        .limit(PAGE_SIZE);

    for (const row of rows) {
      lastId = row.id;
      if (await expireOne(row)) result.expired++;
      else result.failed++;
    }
    if (rows.length < PAGE_SIZE) break;
  }

  return result;
}

async function expireOne(row: {
  id: string;
  orgId: string;
  filePath: string | null;
}): Promise<boolean> {
  const key = packageStorageKey(row.orgId, row.id);
  try {
    if (row.filePath !== null && row.filePath !== key) {
      log.warn("package file path is not its own key, left alone", {
        packageId: row.id,
      });
      return false;
    }
    await deleteStoredFile(key);
    await db
      .update(accountantPackages)
      .set({ status: ACCOUNTANT_PACKAGE_STATUS.EXPIRED, filePath: null })
      .where(
        and(
          eq(accountantPackages.id, row.id),
          eq(accountantPackages.orgId, row.orgId),
          eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.READY),
        ),
      );
    return true;
  } catch (err) {
    log.error("could not expire package", {
      packageId: row.id,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
