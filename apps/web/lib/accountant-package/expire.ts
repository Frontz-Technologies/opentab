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
 * A package is cleaned up once it is this long past its end date. The
 * grace keeps a download that was claimed just before the end date from
 * losing its file, and absorbs clock differences.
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
 * Deletes the ZIP of every `ready` package that is more than
 * `EXPIRY_GRACE_HOURS` past `expires_at`, then marks the row `expired` and
 * clears its file path. Month, counts and the share hashes stay: the old
 * link still answers "this link has ended".
 *
 * The only thing deleted is the key built from the row's own org id and
 * package id, never the stored `file_path`. A row whose `file_path` is
 * something else is logged and left exactly as it is. The file goes first
 * and the row second, so a crash in between leaves a `ready` row without a
 * file that the next run finishes. Safe to run twice and in parallel.
 *
 * It runs for every org (a system job), so one row that always fails must
 * not block the others: each row has its own try/catch and pages advance by
 * id.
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
