import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import {
  accountantPackages,
  ACCOUNTANT_PACKAGE_STATUS,
  type AccountantPackage,
} from "@opentab/db/schema";
import { db } from "@/lib/db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A build that has been `building` longer than this is given up. */
export const STALE_BUILD_MINUTES = 30;

/**
 * Marks this org's `building` rows for the month that are older than
 * `STALE_BUILD_MINUTES` as failed, so a lost job cannot block the month
 * for good. Age is judged by the database clock, the same one that wrote
 * `created_at`. A late job of such a row cannot bring it back: its final
 * update only touches rows that are still `building`.
 */
async function failStaleBuilds(orgId: string, period: string): Promise<void> {
  await db
    .update(accountantPackages)
    .set({ status: ACCOUNTANT_PACKAGE_STATUS.FAILED })
    .where(
      and(
        eq(accountantPackages.orgId, orgId),
        eq(accountantPackages.period, period),
        eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.BUILDING),
        sql`${accountantPackages.createdAt} < now() - make_interval(mins => ${STALE_BUILD_MINUTES})`,
      ),
    );
}

/**
 * Inserts a `building` row for the month. When one already exists the unique
 * index on building rows rejects the insert, and that row is returned with
 * `created: false`, so a double click starts no second build. A stale
 * building row is given up first.
 */
export async function createBuildingPackage(
  orgId: string,
  userId: string,
  period: string,
): Promise<{ id: string; created: boolean }> {
  await failStaleBuilds(orgId, period);
  // The building row can finish between the conflicting insert and the
  // select, so try the pair twice before giving up.
  for (let attempt = 0; attempt < 2; attempt++) {
    const [row] = await db
      .insert(accountantPackages)
      .values({ orgId, createdBy: userId, period })
      .onConflictDoNothing()
      .returning({ id: accountantPackages.id });
    if (row) return { id: row.id, created: true };

    const [existing] = await db
      .select({ id: accountantPackages.id })
      .from(accountantPackages)
      .where(
        and(
          eq(accountantPackages.orgId, orgId),
          eq(accountantPackages.period, period),
          eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.BUILDING),
        ),
      );
    if (existing) return { id: existing.id, created: false };
  }
  throw new Error("Could not create the package");
}

/** The org's packages for a month, newest first. */
export async function listPackages(
  orgId: string,
  period: string,
): Promise<AccountantPackage[]> {
  await failStaleBuilds(orgId, period);
  return db
    .select()
    .from(accountantPackages)
    .where(
      and(
        eq(accountantPackages.orgId, orgId),
        eq(accountantPackages.period, period),
      ),
    )
    .orderBy(desc(accountantPackages.createdAt));
}

/**
 * The package to download: only a ready, unexpired package of this org.
 * Returns null for an unknown id, a malformed id, another org's package
 * and a package that is not ready.
 */
export async function getPackageForDownload(
  orgId: string,
  packageId: string,
): Promise<{ id: string; period: string; filePath: string } | null> {
  if (!UUID.test(packageId)) return null;
  const [pkg] = await db
    .select()
    .from(accountantPackages)
    .where(
      and(
        eq(accountantPackages.id, packageId),
        eq(accountantPackages.orgId, orgId),
        eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.READY),
        or(
          isNull(accountantPackages.expiresAt),
          gt(accountantPackages.expiresAt, new Date()),
        ),
      ),
    );
  if (!pkg?.filePath) return null;
  return { id: pkg.id, period: pkg.period, filePath: pkg.filePath };
}

/** Marks a package failed. Scoped by org so a forged id changes nothing. */
export async function markPackageFailed(
  orgId: string,
  packageId: string,
): Promise<void> {
  await db
    .update(accountantPackages)
    .set({ status: ACCOUNTANT_PACKAGE_STATUS.FAILED })
    .where(
      and(
        eq(accountantPackages.id, packageId),
        eq(accountantPackages.orgId, orgId),
        eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.BUILDING),
      ),
    );
}
