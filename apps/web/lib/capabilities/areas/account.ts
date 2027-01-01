import { z } from "zod";
import { eq } from "drizzle-orm";
import { organisations, users } from "@opentab/db/schema";
import { updateProfileSchema } from "@/lib/entities";
import { isDemoModeEnabled, removeFilesBefore, resetDemoOrg } from "@/lib/demo";
import { userOf } from "../core/context";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError } from "../core/errors";

const profileEntity = defineEntity({
  name: "user_profile",
  title: "User profile",
  description: "The signed-in user's own name.",
  singleton: true,
});

const organisationEntity = defineEntity({
  name: "organisation",
  title: "Organisation",
  description: "The organisation's company details and settings.",
  singleton: true,
});

const updateProfile = defineCapability({
  name: "update_profile",
  entity: "user_profile",
  operation: "update",
  effect: "write",
  title: "Update profile",
  description: "Changes the signed-in user's display name.",
  input: updateProfileSchema.partial(),
  output: z.object({ name: z.string() }),
  risk: "R1",
  permission: "self.manage",
  surfaces: ["web", "agent"],
  revalidate: () => ["/settings/account"],
  handler: async (ctx, { name }) => {
    const [row] = await ctx.db
      .update(users)
      .set({ name, updatedAt: ctx.now() })
      .where(eq(users.id, userOf(ctx)))
      .returning({ name: users.name });
    if (!row) throw new CapabilityError("not_found", "User not found");
    return row;
  },
});

const resetDemo = defineCapability({
  name: "reset_demo_organisation",
  entity: "organisation",
  operation: "act",
  action: "reset_demo",
  target: "entity",
  effect: "write",
  title: "Reset demo organisation",
  description:
    "Resets the demo organisation's business data to the demo baseline.",
  input: z.object({}),
  output: z.object({ reset: z.literal(true) }),
  // Wipes the organisation's data, so it stays on the web.
  risk: "R3",
  permission: "account.manage",
  surfaces: ["web"],
  revalidate: () => [
    "/dashboard",
    "/contacts",
    "/products",
    "/invoices",
    "/expenses",
    "/reports",
    "/settings/account",
  ],
  handler: async (ctx) => {
    if (!isDemoModeEnabled()) {
      throw new CapabilityError("unavailable", "Demo mode is not enabled.");
    }
    const [org] = await ctx.db
      .select({ isDemo: organisations.isDemo })
      .from(organisations)
      .where(eq(organisations.id, ctx.principal.orgId));
    if (!org?.isDemo) {
      throw new CapabilityError(
        "invalid_state",
        "This is not a demo organisation.",
      );
    }
    const startedAt = ctx.now();
    await resetDemoOrg(ctx.db, ctx.principal.orgId);
    // Optional: the next reset removes what this one missed.
    ctx.afterCommit(() => removeFilesBefore(ctx.principal.orgId, startedAt), {
      optional: true,
    });
    return { reset: true as const };
  },
});

export const accountArea = {
  entities: [profileEntity, organisationEntity],
  capabilities: [updateProfile, resetDemo],
};
