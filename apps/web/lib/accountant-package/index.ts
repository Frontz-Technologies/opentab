/**
 * Accountant package module — the month checklist (which documents have a
 * file and which do not) and the ZIP build that collects a month of issued
 * and received documents for an accountant.
 *
 * It only collects documents that already exist. Nothing here issues an
 * invoice or contacts a tax system.
 *
 * @example
 *   import { getMonthChecklist, buildPackage } from "@/lib/accountant-package";
 *
 *   const checklist = await getMonthChecklist(orgId, "2026-03");
 *   await buildPackage(orgId, packageId); // from the background job
 */
export { buildPackage } from "./build-package";
export type { BuildResult } from "./build-package";
export { getMonthChecklist } from "./checklist";
export type { MissingFileRow, MonthChecklist } from "./checklist";
export {
  createBuildingPackage,
  getPackageForDownload,
  listPackages,
  markPackageFailed,
} from "./packages";
export {
  defaultPeriod,
  isFuturePeriod,
  isValidPeriod,
  monthRange,
  periodSchema,
} from "./period";
export { packageStorageKey } from "./storage-key";
export { listShareEvents } from "./share-audit";
export type { ShareEventRow } from "./share-audit";
export {
  createShare,
  DEFAULT_DOWNLOADS,
  DEFAULT_EXPIRY_DAYS,
  MAX_DOWNLOADS,
  listLiveShares,
  MIN_DOWNLOADS,
  revokeShare,
  SHARE_EXPIRY_DAYS,
  shareMatchesToken,
} from "./share-manage";
export type { CreatedShare } from "./share-manage";
export { hashShareToken, isWellFormedToken } from "./share-secrets";
export { attemptUnlock } from "./share-unlock";
export type { UnlockOutcome } from "./share-unlock";
export { recordShareEvent, SHARE_EVENT } from "./share-audit";
export {
  SHARE_COOKIE_NAME,
  SHARE_COOKIE_TTL_SECONDS,
  signShareCookie,
  verifyShareCookie,
} from "./share-cookie";
export { getShareTranslator, pickShareLocale } from "./share-i18n";
export { buildShareEmail } from "./share-email";
export type { ShareLocale } from "./share-email";
export { claimDownload, getShareView, releaseDownload } from "./share-public";
export { buildShareLink, getShareBaseUrl, isPrivateHost } from "./share-url";
export { releaseEmailSlot, reserveEmailSlot } from "./share-email-quota";
