import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { aiUsage, organisations, type NewAiUsageRow } from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";

/** Start of the current UTC month. */
function monthStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Deployment-key spend of the org this UTC month, in micros. Org-key calls are not counted. */
export async function deploymentSpendMicros(
  orgId: string,
  base?: Db,
): Promise<number> {
  return inOrg(
    { orgId },
    async (db) => {
      const [row] = await db
        .select({
          total: sql<string>`coalesce(sum(${aiUsage.costMicros}), 0)`,
        })
        .from(aiUsage)
        .where(
          and(
            eq(aiUsage.orgId, orgId),
            eq(aiUsage.keySource, "deployment"),
            gte(aiUsage.occurredAt, monthStart()),
          ),
        );
      return Number(row?.total ?? 0);
    },
    { base, readOnly: true },
  );
}

/** One short scope after the call finished, never around it. */
export async function insertUsage(
  row: NewAiUsageRow,
  base?: Db,
): Promise<void> {
  await inOrg(
    { orgId: row.orgId },
    async (db) => {
      await db.insert(aiUsage).values(row);
    },
    { base },
  );
}

/** Whether the organisation is a demo organisation (it holds sample data). */
export async function isDemoOrganisation(
  orgId: string,
  base?: Db,
): Promise<boolean> {
  return inOrg(
    { orgId },
    async (db) => {
      const [row] = await db
        .select({ isDemo: organisations.isDemo })
        .from(organisations)
        .where(eq(organisations.id, orgId))
        .limit(1);
      return row?.isDemo === true;
    },
    { base, readOnly: true },
  );
}
