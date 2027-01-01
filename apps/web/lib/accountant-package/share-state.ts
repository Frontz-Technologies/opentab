import { sql } from "drizzle-orm";
import { accountantPackages as t } from "@opentab/db/schema";

/**
 * True when the link can still open its package: not revoked, neither it nor
 * the package expired, package ready with a file, downloads left. One
 * definition, evaluated by the database clock, shared by the attempt claim, page
 * and download claim.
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
