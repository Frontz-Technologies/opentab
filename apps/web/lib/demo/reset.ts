import { eq, inArray } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { deleteStoredFile, listOrgObjects } from "@/lib/storage";
import { DEMO_ORG } from "./data-pool";
import { populateOrgDemo, clearOrgData } from "./populate";

export function isDemoModeEnabled(): boolean {
  return process.env.DEMO_SAMPLE_DATA_ENABLED === "true";
}

/** The company profile and the members' language and theme, as the demo starts. */
async function restoreDemoSettings(tx: Db, orgId: string): Promise<void> {
  await tx
    .update(schema.organisations)
    .set({
      name: DEMO_ORG.name,
      taxId: DEMO_ORG.taxId,
      taxAuthority: DEMO_ORG.taxAuthority,
      countryCode: DEMO_ORG.countryCode,
      defaultCurrency: DEMO_ORG.defaultCurrency,
      addressLine1: DEMO_ORG.addressLine1,
      addressLine2: null,
      city: DEMO_ORG.city,
      postalCode: DEMO_ORG.postalCode,
      region: DEMO_ORG.region,
      phone: DEMO_ORG.phone,
      email: null,
      logoUrl: null,
      fiscalYearStart: 1,
      vatRegistered: null,
      taxSettings: null,
      setupCompletedSteps: [],
    })
    .where(eq(schema.organisations.id, orgId));
  await tx
    .delete(schema.userPreferences)
    .where(
      inArray(
        schema.userPreferences.userId,
        tx
          .select({ id: schema.orgMemberships.userId })
          .from(schema.orgMemberships)
          .where(eq(schema.orgMemberships.orgId, orgId)),
      ),
    );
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
  await restoreDemoSettings(tx, orgId);
  await populateOrgDemo(tx, orgId);
  await removeUnattachedFiles(orgId);
}

/** Temp uploads that were never attached and import files go with the reset. */
async function removeUnattachedFiles(orgId: string): Promise<void> {
  for (const { key } of await listOrgObjects(orgId)) {
    if (/^[^/]+\/(expenses|imports)\/tmp\//.test(key)) {
      await deleteStoredFile(key);
    }
  }
}
