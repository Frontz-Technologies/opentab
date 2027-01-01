import { and, eq, inArray } from "drizzle-orm";
import { accountantPackages } from "@opentab/db/schema";
import type { FileScope } from "@/lib/files";
import { deleteStoredFile, listLocalFiles } from "@/lib/storage";

/** A temp file is only swept once it is this old, far past any live build. */
const TEMP_FILE_MIN_AGE_HOURS = 24;

/**
 * Killed builds leave `<uuid>.zip.<uuid>.tmp`: putFileStream's temp name,
 * written to local disk before the rename into place.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TEMP_NAME = new RegExp(`^${UUID}\\.zip\\.${UUID}\\.tmp$`);

/**
 * Removes temp files left by killed package builds in one org's packages folder.
 * Only the builder's temp name, directly in `<orgId>/packages/`, older than
 * TEMP_FILE_MIN_AGE_HOURS, and never a key a row points at. Local disk only: a
 * dead S3 upload leaves no object behind.
 */
export async function sweepOrgPackageTempFiles(
  inOrg: FileScope,
  orgId: string,
  now = Date.now(),
): Promise<number> {
  const cutoff = now - TEMP_FILE_MIN_AGE_HOURS * 3_600_000;
  const folder = `${orgId}/packages`;
  const stale = (await listLocalFiles(folder)).filter(
    (f) => TEMP_NAME.test(f.name) && f.mtimeMs < cutoff,
  );
  if (stale.length === 0) return 0;

  const keys = stale.map((f) => `${folder}/${f.name}`);
  const rows = await inOrg((db) =>
    db
      .select({ filePath: accountantPackages.filePath })
      .from(accountantPackages)
      .where(
        and(
          eq(accountantPackages.orgId, orgId),
          inArray(accountantPackages.filePath, keys),
        ),
      ),
  );
  const referenced = new Set(rows.map((r) => r.filePath));
  let removed = 0;
  for (const key of keys) {
    if (referenced.has(key)) continue;
    await deleteStoredFile(key);
    removed++;
  }
  return removed;
}
