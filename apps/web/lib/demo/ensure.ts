import { eq } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import { auth } from "@/lib/auth-server";
import { inOrg, inUser } from "@/lib/tenancy";
import { DEMO_USER, DEMO_ORG } from "./data-pool";
import { populateOrgDemo, clearOrgData } from "./populate";

export function isDemoModeEnabled(): boolean {
  return process.env.DEMO_SAMPLE_DATA_ENABLED === "true";
}

// Idempotent: creates the demo user via better-auth so its hooks fire, seeds
// data; cheap no-op once the demo org is populated.
export async function ensureDemoAccount(): Promise<{ orgId: string }> {
  if (!isDemoModeEnabled()) {
    throw new Error("DEMO_SAMPLE_DATA_ENABLED is not set");
  }

  // Look up an existing demo user (a Better Auth table, no organisation yet).
  const { internalAdapter } = await auth.$context;
  const existing = await internalAdapter.findUserByEmail(DEMO_USER.email);

  let userId: string;
  if (existing) {
    userId = existing.user.id;
  } else {
    const res = await auth.api.signUpEmail({
      body: {
        email: DEMO_USER.email,
        password: DEMO_USER.password,
        name: DEMO_USER.name,
      },
    });
    userId = res.user.id;
  }

  // Find the user's org (the auth hook created exactly one on sign-up).
  const membership = await inUser(userId, (db) =>
    db
      .select({ orgId: schema.orgMemberships.orgId })
      .from(schema.orgMemberships)
      .where(eq(schema.orgMemberships.userId, userId))
      .limit(1),
  );
  if (membership.length === 0) {
    throw new Error("Demo user has no org membership — auth hook failed?");
  }
  const orgId = membership[0].orgId;

  await inOrg({ orgId, userId }, async (db) => {
    // Stamp as demo + fill the narrative org profile if not already done.
    await db
      .update(schema.organisations)
      .set({
        isDemo: true,
        name: DEMO_ORG.name,
        taxId: DEMO_ORG.taxId,
        taxAuthority: DEMO_ORG.taxAuthority,
        countryCode: DEMO_ORG.countryCode,
        defaultCurrency: DEMO_ORG.defaultCurrency,
        addressLine1: DEMO_ORG.addressLine1,
        city: DEMO_ORG.city,
        postalCode: DEMO_ORG.postalCode,
        region: DEMO_ORG.region,
        phone: DEMO_ORG.phone,
      })
      .where(eq(schema.organisations.id, orgId));

    // Populate only if the business tables are empty for this org.
    const invoiceCount = await db
      .select({ id: schema.invoices.id })
      .from(schema.invoices)
      .where(eq(schema.invoices.orgId, orgId))
      .limit(1);
    if (invoiceCount.length === 0) {
      await populateOrgDemo(db, orgId);
    }
  });

  return { orgId };
}

// Wipe and re-populate the demo org in one go â€” what the "Reset demo"
// button invokes. Only runs when the invoking org is flagged isDemo.
export async function resetDemoOrg(
  orgId: string,
  userId: string,
): Promise<void> {
  await inOrg({ orgId, userId }, async (db) => {
    const row = await db
      .select({ isDemo: schema.organisations.isDemo })
      .from(schema.organisations)
      .where(eq(schema.organisations.id, orgId))
      .limit(1);
    if (row.length === 0 || !row[0].isDemo) {
      throw new Error("resetDemoOrg called on a non-demo org");
    }
    await clearOrgData(db, orgId);
    await populateOrgDemo(db, orgId);
  });
}
