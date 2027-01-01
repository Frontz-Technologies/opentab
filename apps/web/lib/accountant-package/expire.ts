import { and, asc, eq, sql } from "drizzle-orm";
import {
  accountantPackages,
  ACCOUNTANT_PACKAGE_STATUS,
} from "@opentab/db/schema";
import type { FileScope } from "@/lib/files";
import { createLogger } from "@/lib/logging";
import { deleteStoredFile } from "@/lib/storage";
import { dbNow } from "./share-clock";
import { packageStorageKey } from "./storage-key";

const log = createLogger("accountant-package-expire");

/**
 * Grace keeps a download claimed just before the end date from losing its file,
 * and absorbs clock differences.
 */
const EXPIRY_GRACE_HOURS = 24;

export interface ExpireResult {
  /** Rows marked `expired` (their ZIP is gone). */
  expired: number;
  /** Rows left `ready` because the storage delete failed or the path was unexpected. */
  failed: number;
}

/**
 * Expires one org's `ready` packages past `EXPIRY_GRACE_HOURS`: delete the ZIP,
 * mark the row `expired`, clear its file path. Month, counts, share hashes stay.
 * Deletes only the key from the org id and package id, never the stored
 * `file_path`; foreign paths are logged and left alone. File goes before the
 * row, so a crash leaves a `ready` row the next run finishes. Safe to run twice
 * and in parallel; one failing row does not block the rest.
 */
export async function expireOrgPackages(
  inOrg: FileScope,
  orgId: string,
): Promise<ExpireResult> {
  const rows = await inOrg((db) =>
    db
      .select({
        id: accountantPackages.id,
        filePath: accountantPackages.filePath,
      })
      .from(accountantPackages)
      .where(
        and(
          eq(accountantPackages.orgId, orgId),
          eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.READY),
          sql`${accountantPackages.expiresAt} < ${dbNow} - make_interval(hours => ${EXPIRY_GRACE_HOURS})`,
        ),
      )
      .orderBy(asc(accountantPackages.id)),
  );

  const result: ExpireResult = { expired: 0, failed: 0 };
  for (const row of rows) {
    if (await expireOne(inOrg, { ...row, orgId })) result.expired++;
    else result.failed++;
  }
  return result;
}

async function expireOne(
  inOrg: FileScope,
  row: { id: string; orgId: string; filePath: string | null },
): Promise<boolean> {
  const key = packageStorageKey(row.orgId, row.id);
  try {
    if (row.filePath !== null && row.filePath !== key) {
      log.warn("package file path is not its own key, left alone", {
        packageId: row.id,
      });
      return false;
    }
    await deleteStoredFile(key);
    await inOrg((db) =>
      db
        .update(accountantPackages)
        .set({ status: ACCOUNTANT_PACKAGE_STATUS.EXPIRED, filePath: null })
        .where(
          and(
            eq(accountantPackages.id, row.id),
            eq(accountantPackages.orgId, row.orgId),
            eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.READY),
          ),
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
