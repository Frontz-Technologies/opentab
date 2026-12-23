import { eq } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { populateOrgDemo, clearOrgData } from "./populate";

export function isDemoModeEnabled(): boolean {
  return process.env.DEMO_SAMPLE_DATA_ENABLED === "true";
}

// Wipe and re-populate the demo org in one go — what the "Reset demo"
// button invokes. Only runs when the invoking org is flagged isDemo.
export async function resetDemoOrg(tx: Db, orgId: string): Promise<void> {
  const row = await tx
    .select({ isDemo: schema.organisations.isDemo })
    .from(schema.organisations)
    .where(eq(schema.organisations.id, orgId))
    .limit(1);
  if (row.length === 0 || !row[0].isDemo) {
    throw new Error("resetDemoOrg called on a non-demo org");
  }
  await clearOrgData(tx, orgId);
  await populateOrgDemo(tx, orgId);
}
