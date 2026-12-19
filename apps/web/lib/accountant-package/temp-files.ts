import { inArray } from "drizzle-orm";
import { accountantPackages } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { deleteStoredFile, listLocalFiles } from "@/lib/storage";

const log = createLogger("accountant-package-temp-files");

/** A temp file is only swept once it is this old, far past any live build. */
export const TEMP_FILE_MIN_AGE_HOURS = 24;

/**
 * Killed builds leave `<uuid>.zip.<uuid>.tmp`: putFileStream's temp name,
 * written to local disk before the rename into place.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TEMP_NAME = new RegExp(`^${UUID}\\.zip\\.${UUID}\\.tmp$`);

/**
 * Removes temp files left by killed package builds in org packages folders.
 * Only the builder's temp name, directly in `<orgId>/packages/`, older than
 * TEMP_FILE_MIN_AGE_HOURS, and never a key a row points at. Local disk only: a
 * dead S3 upload leaves no object behind.
 */
export async function sweepStrayPackageTempFiles(
  now = Date.now(),
): Promise<number> {
  const cutoff = now - TEMP_FILE_MIN_AGE_HOURS * 3_600_000;
  // System job over all orgs: each folder below is built from the org's own id.
  const orgs = await db
    .selectDistinct({ orgId: accountantPackages.orgId })
    .from(accountantPackages);
  let removed = 0;

  for (const { orgId } of orgs) {
    try {
      const folder = `${orgId}/packages`;
      const stale = (await listLocalFiles(folder)).filter(
        (f) => TEMP_NAME.test(f.name) && f.mtimeMs < cutoff,
      );
      if (stale.length === 0) continue;

      const keys = stale.map((f) => `${folder}/${f.name}`);
      const referenced = new Set(
        (
          await db
            .select({ filePath: accountantPackages.filePath })
            .from(accountantPackages)
            .where(inArray(accountantPackages.filePath, keys))
        ).map((r) => r.filePath),
      );
      for (const key of keys) {
        if (referenced.has(key)) continue;
        await deleteStoredFile(key);
        removed++;
      }
    } catch (err) {
      // One org's folder must not stop the others.
      log.error("could not sweep an org's package temp files", {
        orgId,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return removed;
}
