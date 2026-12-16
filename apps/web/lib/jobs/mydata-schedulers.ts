import { and, eq } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import {
  listMydataScheduledOrgIds,
  scheduleMydataSync,
  unscheduleMydataSync,
} from "./queues";

const log = createLogger("job:mydata-schedulers");

// Active myDATA credential condition, scoped by orgId when an org is named.
export function activeMydataCredential(orgId?: string): SQL | undefined {
  const { orgId: orgIdColumn, kind, isActive } = countryIntegrationCredentials;
  return orgId !== undefined
    ? and(eq(orgIdColumn, orgId), eq(kind, "mydata"), eq(isActive, true))
    : and(eq(kind, "mydata"), eq(isActive, true));
}

/**
 * Makes the schedulers match the credentials: one per org with an active
 * myDATA credential, none for anyone else. One failing org never stops the
 * others.
 *
 * Upserting a scheduler in BullMQ moves its waiting job to the back of the
 * queue and rewrites the delayed jobs, so the 15-minute run only creates the
 * schedulers that are missing. `refresh: true` (worker boot) re-upserts every
 * wanted org, so a changed interval or options reach the existing ones too.
 */
export async function reconcileMydataSchedulers(
  opts: { refresh?: boolean } = {},
): Promise<{ scheduled: number; removed: number }> {
  const rows = await db
    .select({ orgId: countryIntegrationCredentials.orgId })
    .from(countryIntegrationCredentials)
    .where(activeMydataCredential());
  const wanted = new Set(rows.map((r) => r.orgId));
  const existing = new Set(await listMydataScheduledOrgIds());
  let scheduled = 0;
  let removed = 0;

  for (const orgId of wanted) {
    if (!opts.refresh && existing.has(orgId)) continue;
    try {
      await scheduleMydataSync(orgId);
      scheduled++;
    } catch (err) {
      log.warn("could not schedule mydata sync", {
        orgId,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }
  for (const orgId of existing) {
    if (wanted.has(orgId)) continue;
    try {
      // A credential saved after the first read has just made its own
      // scheduler; look again before removing it.
      const active = await db
        .select({ orgId: countryIntegrationCredentials.orgId })
        .from(countryIntegrationCredentials)
        .where(activeMydataCredential(orgId))
        .limit(1);
      if (active.length > 0) continue;
      await unscheduleMydataSync(orgId);
      removed++;
    } catch (err) {
      log.warn("could not remove mydata scheduler", {
        orgId,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { scheduled, removed };
}
