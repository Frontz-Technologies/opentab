// The lib's readers and writers, each in its own real tenant scope on the app
// pool (the test mocks `@/lib/tenancy/pool`), as their callers run them.
import type { Db } from "@opentab/db";
import * as lib from "@/lib/accountant-package";
import { inOrg } from "@/lib/tenancy";

const scoped = <T>(orgId: string, fn: (db: Db) => Promise<T>) =>
  inOrg({ orgId }, fn);

export const createBuildingPackage = (
  orgId: string,
  userId: string,
  period: string,
) =>
  scoped(orgId, (db) => lib.createBuildingPackage(orgId, userId, period, db));
export const listPackages = (orgId: string, period: string) =>
  scoped(orgId, (db) => lib.listPackages(orgId, period, db));
export const getPackageForDownload = (orgId: string, packageId: string) =>
  scoped(orgId, (db) => lib.getPackageForDownload(orgId, packageId, db));
export const markPackageFailed = (orgId: string, packageId: string) =>
  scoped(orgId, (db) => lib.markPackageFailed(orgId, packageId, db));
export const getMonthChecklist = (orgId: string, period: string) =>
  scoped(orgId, (db) => lib.getMonthChecklist(orgId, period, db));
export const listShareEvents = (orgId: string, packageId: string) =>
  scoped(orgId, (db) => lib.listShareEvents(orgId, packageId, db));
export const listLiveShares = (orgId: string, period: string) =>
  scoped(orgId, (db) => lib.listLiveShares(orgId, period, db));
