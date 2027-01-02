import { sql } from "drizzle-orm";
import { accountantPackages as t } from "@opentab/db/schema";

/**
 * The one definition, by the database clock, for the attempt claim, the page
 * and the download claim.
 */
export const shareIsActive = sql`(
  ${t.shareRevokedAt} IS NULL
  AND ${t.shareExpiresAt} > now()
  AND (${t.expiresAt} IS NULL OR ${t.expiresAt} > now())
  AND ${t.status} = 'ready'
  AND ${t.filePath} IS NOT NULL
  AND ${t.shareMaxDownloads} IS NOT NULL
  AND ${t.shareAccessCount} < ${t.shareMaxDownloads}
)`;
