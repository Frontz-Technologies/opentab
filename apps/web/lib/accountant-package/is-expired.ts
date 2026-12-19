import { ACCOUNTANT_PACKAGE_STATUS } from "@opentab/db/schema";

/**
 * True when no ZIP is downloadable: status `expired`, or `ready` past its end
 * date before cleanup runs. Other statuses never expire.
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
