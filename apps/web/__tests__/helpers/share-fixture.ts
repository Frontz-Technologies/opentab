import { sql } from "drizzle-orm";
import { accountantPackages } from "@opentab/db/schema";
import type { createTestDb } from "@opentab/db/test-utils";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

/**
 * A ready package with a file, expiring in 30 days by the database clock.
 * Times are written in SQL from the database clock in UTC, so the tests
 * do not depend on the time zone of the machine that runs them.
 */
export async function seedReadyPackage(
  db: TestDb,
  org: { orgId: string; userId: string },
  fields: Partial<typeof accountantPackages.$inferInsert> = {},
) {
  const [row] = await db
    .insert(accountantPackages)
    .values({
      orgId: org.orgId,
      createdBy: org.userId,
      period: "2026-03",
      status: "ready",
      filePath: `${org.orgId}/packages/test.zip`,
      fileSize: 1234,
      entryCount: 3,
      missingCount: 0,
      expiresAt: sql`((now() AT TIME ZONE 'UTC') + interval '30 days')`,
      ...fields,
    })
    .returning();
  return row;
}

/** Runs an UPDATE of share columns using SQL expressions on the DB clock. */
export async function setShareColumns(
  db: TestDb,
  id: string,
  set: Record<string, string>,
) {
  const assignments = Object.entries(set)
    .map(([col, expr]) => `"${col}" = ${expr}`)
    .join(", ");
  await db.execute(
    sql.raw(
      `UPDATE "accountant_package" SET ${assignments} WHERE id = '${id}'`,
    ),
  );
}

export const DB_UTC_NOW = `(now() AT TIME ZONE 'UTC')`;
