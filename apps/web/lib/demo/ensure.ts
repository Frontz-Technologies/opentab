import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import { auth } from "@/lib/auth-server";
import { inOrg, inUser } from "@/lib/tenancy";
import { generateUniqueSlug } from "@/lib/utils";
import { DEMO_USER, DEMO_ORG } from "./data-pool";
import { checkDemoAddress } from "./account";
import { populateOrgDemo } from "./populate";
import { withDemoLock } from "./lock";
import { isDemoModeEnabled } from "./reset";

export { isDemoModeEnabled } from "./reset";

export const DEMO_ADDRESS_TAKEN =
  "The demo cannot be used: its address belongs to a real account.";

// Idempotent: creates the demo user via better-auth so its hooks fire, seeds
// data; cheap no-op once the demo org is populated. Callers take turns: two
// first visits at once would both create the user.
export async function ensureDemoAccount(): Promise<{ orgId: string }> {
  if (!isDemoModeEnabled()) {
    throw new Error("DEMO_SAMPLE_DATA_ENABLED is not set");
  }
  return withDemoLock(createDemoAccount);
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
  const orgId = randomUUID();
  await inOrg({ orgId, userId }, async (tx) => {
    await tx.insert(schema.organisations).values({
      id: orgId,
      name: DEMO_ORG.name,
      slug: generateUniqueSlug(DEMO_ORG.name),
      isDemo: true,
    });
    await tx.insert(schema.orgMemberships).values({
      userId,
      orgId,
      role: "owner",
      acceptedAt: new Date(),
    });
  });
  return orgId;
}

async function createDemoAccount(): Promise<{ orgId: string }> {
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
        addressLine1: DEMO_ORG.addressLine1,
        city: DEMO_ORG.city,
        postalCode: DEMO_ORG.postalCode,
        region: DEMO_ORG.region,
        phone: DEMO_ORG.phone,
      })
      .where(eq(schema.organisations.id, orgId));

    // Populate only if the business tables are empty for this org: no
    // document and no old invoice.
    const [oldInvoice] = await db
      .select({ id: schema.invoices.id })
      .from(schema.invoices)
      .where(eq(schema.invoices.orgId, orgId))
      .limit(1);
    const [document] = await db
      .select({ id: schema.documents.id })
      .from(schema.documents)
      .where(eq(schema.documents.orgId, orgId))
      .limit(1);
    if (!oldInvoice && !document) {
      await populateOrgDemo(db, orgId);
    }
  });

  return { orgId };
}
