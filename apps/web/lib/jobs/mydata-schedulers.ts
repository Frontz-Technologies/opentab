import { and, eq } from "drizzle-orm";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import {
  listMydataScheduledOrgIds,
  scheduleMydataSync,
  unscheduleMydataSync,
} from "./queues";

const log = createLogger("job:mydata-schedulers");

/**
 * Makes the schedulers match the credentials: one per org with an active
 * myDATA credential, none for anyone else. Run at worker boot, so a scheduler
 * lost to a Redis wipe or a failed save comes back, and one left behind by a
 * deleted credential goes away. One failing org never stops the others.
 */
export async function reconcileMydataSchedulers(): Promise<{
  scheduled: number;
  removed: number;
}> {
  const rows = await db
    .select({ orgId: countryIntegrationCredentials.orgId })
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.kind, "mydata"),
        eq(countryIntegrationCredentials.isActive, true),
      ),
    );
  const wanted = new Set(rows.map((r) => r.orgId));
  let scheduled = 0;
  let removed = 0;

  for (const orgId of wanted) {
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
  for (const orgId of await listMydataScheduledOrgIds()) {
    if (wanted.has(orgId)) continue;
    try {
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
