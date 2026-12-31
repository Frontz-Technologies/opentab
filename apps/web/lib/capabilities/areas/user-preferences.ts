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

/** The row without its keys and timestamps. */
function toPrefs(row: typeof userPreferences.$inferSelect) {
  const {
    id: _id,
    userId: _userId,
    createdAt: _c,
    updatedAt: _u,
    ...prefs
  } = row;
  return prefs;
}

const SHOWN_LOCALES = ["en", "el", "es"];

/** The language the page shows: the browser's cookie on the web, else the context's. */
async function shownLocale(ctx: HandlerContext): Promise<string> {
  if (ctx.channel === "web") {
    const cookie = (await cookies()).get("locale")?.value;
    if (cookie && SHOWN_LOCALES.includes(cookie)) return cookie;
  }
  return ctx.org.locale;
}

/**
 * Writes the caller's own row: insert it, or update the row already there.
 * `patch` holds only the fields the caller sent; drizzle leaves an undefined
 * value out of `values` and `set`.
 */
async function savePrefs(ctx: HandlerContext, patch: Record<string, unknown>) {
  const [row] = await ctx.db
    .insert(userPreferences)
    // A first save of another field must not turn the language to English:
    // the new row stores the language the page shows now.
    .values({
      userId: ctx.principal.userId,
      locale: await shownLocale(ctx),
      ...patch,
    })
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
  // Optional: the value is saved, and the next web save echoes it again.
  ctx.afterCommit(
    async () => {
      (await cookies()).set(name, value, {
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
        sameSite: "lax",
      });
    },
    { optional: true },
  );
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
  surfaces: ["web"],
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
