import { eq, inArray } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { deleteStoredFile, listOrgObjects } from "@/lib/storage";
import { createLogger } from "@/lib/logging";
import { DEMO_ORG } from "./data-pool";
import { populateOrgDemo, clearOrgData } from "./populate";

const log = createLogger("demo-reset");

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
}

/**
 * Deletes every stored object of the organisation that is older than `before`
 * (the start of the reset): files without a row, temp uploads and import files
 * go too. Runs after the reset commits; a storage outage is logged, never
 * raised, and the next reset removes what was missed.
 */
export async function removeFilesBefore(
  orgId: string,
  before: Date,
): Promise<void> {
  try {
    for (const { key, modified } of await listOrgObjects(orgId)) {
      if (modified < before) await deleteStoredFile(key);
    }
  } catch (err) {
    log.warn("could not remove stored files", {
      orgId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}
