import { eq } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import type { Auth, AuthContext } from "better-auth";
import { inOrg, inUser } from "@/lib/tenancy";
import { createCompany } from "@/lib/company";
import { DEMO_USER, DEMO_ORG } from "./data-pool";
import { checkDemoAddress } from "./account";
import { populateOrgDemo } from "./populate";
import { hasNoBusinessRows } from "./business-rows";
import { withDemoLock } from "./lock";
import { isDemoModeEnabled } from "./reset";

type DemoAuth = {
  $context: Promise<{
    internalAdapter: AuthContext["internalAdapter"];
    password: Pick<AuthContext["password"], "hash" | "verify">;
  }>;
  api: Pick<Auth["api"], "signUpEmail">;
};

export const DEMO_ADDRESS_TAKEN =
  "The demo cannot be used: its address belongs to a real account.";

// Idempotent: signs the demo user up so auth's hooks fire, then fills its org.
// Callers take turns: two first visits at once would both create the user.
export async function ensureDemoAccount(
  auth: DemoAuth,
): Promise<{ orgId: string }> {
  if (!isDemoModeEnabled()) {
    throw new Error("DEMO_SAMPLE_DATA_ENABLED is not set");
  }
  return withDemoLock(() => createDemoAccount(auth));
}

/**
 * The demo user's organisation. A user left without one (a stop between the
 * sign-up's two inserts) gets it here, so a restart or a visit repairs it.
 */
async function findOrCreateOrg(userId: string): Promise<string> {
  const membership = await inUser(userId, (db) =>
    db
      .select({ orgId: schema.orgMemberships.orgId })
      .from(schema.orgMemberships)
      .where(eq(schema.orgMemberships.userId, userId))
      .limit(1),
  );
  if (membership.length > 0) return membership[0].orgId;
  return createCompany({
    userId,
    name: DEMO_ORG.name,
    country: DEMO_ORG.countryCode,
    currency: DEMO_ORG.defaultCurrency,
    timeZone: DEMO_ORG.timeZone,
    isDemo: true,
  });
}

async function createDemoAccount(auth: DemoAuth): Promise<{ orgId: string }> {
  // Look up an existing demo user (a Better Auth table, no organisation yet).
  const ctx = await auth.$context;
  const address = await checkDemoAddress(ctx);
  if (address === "taken") {
    // A real person's account: never take it over.
    throw new Error(DEMO_ADDRESS_TAKEN);
  }
  const existing =
    address === "demo"
      ? await ctx.internalAdapter.findUserByEmail(DEMO_USER.email)
      : null;

  let userId: string;
  if (existing) {
    userId = existing.user.id;
    // The demo account is whatever the demo says it is: the known password.
    await ctx.internalAdapter.updatePassword(
      userId,
      await ctx.password.hash(DEMO_USER.password),
    );
  } else {
    const res = await auth.api.signUpEmail({
      body: {
        email: DEMO_USER.email,
        password: DEMO_USER.password,
        name: DEMO_USER.name,
        // Spread: Better Auth types its own body fields only.
        ...{
          country: DEMO_ORG.countryCode,
          currency: DEMO_ORG.defaultCurrency,
          timeZone: DEMO_ORG.timeZone,
        },
      },
    });
    userId = res.user.id;
  }

  const orgId = await findOrCreateOrg(userId);

  // The mark first, in its own transaction: a filling that fails leaves a
  // marked organisation, and the next start repairs it.
  await inOrg({ orgId, userId }, (db) =>
    db
      .update(schema.organisations)
      .set({ isDemo: true })
      .where(eq(schema.organisations.id, orgId)),
  );
  await ctx.internalAdapter.updateUser(userId, { isDemo: true });

  await inOrg({ orgId, userId }, async (db) => {
    // Fill the narrative org profile if not already done.
    await db
      .update(schema.organisations)
      .set({
        name: DEMO_ORG.name,
        taxId: DEMO_ORG.taxId,
        taxAuthority: DEMO_ORG.taxAuthority,
        countryCode: DEMO_ORG.countryCode,
        defaultCurrency: DEMO_ORG.defaultCurrency,
        timeZone: DEMO_ORG.timeZone,
        addressLine1: DEMO_ORG.addressLine1,
        city: DEMO_ORG.city,
        postalCode: DEMO_ORG.postalCode,
        region: DEMO_ORG.region,
        phone: DEMO_ORG.phone,
      })
      .where(eq(schema.organisations.id, orgId));

    if (await hasNoBusinessRows(db, orgId)) {
      await populateOrgDemo(db, orgId);
    }
  });

  return { orgId };
}
