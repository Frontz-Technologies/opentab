import { z } from "zod";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { userPreferences } from "@opentab/db/schema";
import { updateUserPreferencesSchema } from "@/lib/entities";
import { THEME_COOKIE_NAME } from "@/lib/theme";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import type { HandlerContext } from "../core/context";

const userPreferencesEntity = defineEntity({
  name: "user_preferences",
  title: "User preferences",
  description: "The signed-in user's own display and notification settings.",
  singleton: true,
});

const prefsOutput = z.object({
  theme: z.string(),
  density: z.string(),
  locale: z.string(),
  dateFormat: z.string(),
  numberFormat: z.string(),
  notifyInvoicePaid: z.boolean(),
  notifyExpenseApproved: z.boolean(),
});

function toPrefs(row: typeof userPreferences.$inferSelect) {
  return {
    theme: row.theme,
    density: row.density,
    locale: row.locale,
    dateFormat: row.dateFormat,
    numberFormat: row.numberFormat,
    notifyInvoicePaid: row.notifyInvoicePaid,
    notifyExpenseApproved: row.notifyExpenseApproved,
  };
}

/**
 * Writes the caller's own row: insert it, or update the row already there.
 * `patch` holds only the fields the caller sent; drizzle leaves an undefined
 * value out of `values` and `set`.
 */
async function savePrefs(ctx: HandlerContext, patch: Record<string, unknown>) {
  const [row] = await ctx.db
    .insert(userPreferences)
    .values({ userId: ctx.principal.userId, ...patch })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: { ...patch, updatedAt: ctx.now() },
    })
    .returning();
  return toPrefs(row);
}

/** The pre-hydration script and next-intl read these cookies, so web saves echo them. */
function echoCookie(ctx: HandlerContext, name: string, value?: string) {
  if (!value || ctx.channel !== "web") return;
  ctx.afterCommit(async () => {
    (await cookies()).set(name, value, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
  });
}

const getUserPreferences = defineCapability({
  name: "get_user_preferences",
  entity: "user_preferences",
  operation: "get",
  effect: "read",
  title: "Get user preferences",
  description: "Reads the signed-in user's own settings.",
  input: z.object({}),
  output: prefsOutput.nullable(),
  risk: "R0",
  permission: "self.manage",
  surfaces: ["web", "agent"],
  handler: async (ctx) => {
    const [row] = await ctx.db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, ctx.principal.userId))
      .limit(1);
    return row ? toPrefs(row) : null;
  },
});

const updateUserPreferences = defineCapability({
  name: "update_user_preferences",
  entity: "user_preferences",
  operation: "update",
  effect: "write",
  title: "Update user preferences",
  description:
    "Changes theme, density, language, formats or notifications. Send only the fields to change.",
  input: updateUserPreferencesSchema,
  output: prefsOutput,
  risk: "R1",
  permission: "self.manage",
  surfaces: ["web", "agent"],
  revalidate: () => ["/", "/settings/appearance", "/settings/general"],
  handler: async (ctx, input) => {
    const row = await savePrefs(ctx, input);
    echoCookie(ctx, THEME_COOKIE_NAME, input.theme);
    echoCookie(ctx, "locale", input.locale);
    return row;
  },
});

export const userPreferencesArea = {
  entities: [userPreferencesEntity],
  capabilities: [getUserPreferences, updateUserPreferences],
};
