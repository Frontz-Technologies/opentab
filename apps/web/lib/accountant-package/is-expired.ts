import { ACCOUNTANT_PACKAGE_STATUS } from "@opentab/db/schema";

/**
 * True when the package has no downloadable ZIP any more: the cleanup has
 * marked it `expired`, or it is `ready` but past its end date and the
 * cleanup has not run yet. Other statuses never expire (a build in progress
 * or a failed one has no end date to speak of).
 */
export function isPackageExpired(
  pkg: { status: string; expiresAt: Date | null },
  now: Date,
): boolean {
  if (pkg.status === ACCOUNTANT_PACKAGE_STATUS.EXPIRED) return true;
  return (
    pkg.status === ACCOUNTANT_PACKAGE_STATUS.READY &&
    pkg.expiresAt !== null &&
    pkg.expiresAt.getTime() <= now.getTime()
  );
}
