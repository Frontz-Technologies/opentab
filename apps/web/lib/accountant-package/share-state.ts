import { sql } from "drizzle-orm";
import { accountantPackages as t } from "@opentab/db/schema";
import { dbNow } from "./share-clock";

/**
 * True when the link can still open its package: not revoked, not expired
 * (the share's own expiry and the package's), the package ready with a file,
 * and downloads left. One definition, evaluated by the database clock, shared
 * by the attempt claim, the page and the download claim.
 */
export const shareIsActive = sql`(
  ${t.shareRevokedAt} IS NULL
  AND ${t.shareExpiresAt} > ${dbNow}
  AND (${t.expiresAt} IS NULL OR ${t.expiresAt} > ${dbNow})
  AND ${t.status} = 'ready'
  AND ${t.filePath} IS NOT NULL
  AND ${t.shareMaxDownloads} IS NOT NULL
  AND ${t.shareAccessCount} < ${t.shareMaxDownloads}
)`;
