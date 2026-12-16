import "server-only";
import { eq } from "drizzle-orm";
import { userPreferences } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { SessionContext } from "@/lib/session";
import { getToolContext } from "@/lib/tool-catalogue";
import { toUserDateFormat, type UserFormatPrefs } from "@/lib/user-format";

/**
 * The user's saved date format and number format, and the time zone the rest
 * of the app uses for them (the saved zone, or the country default while the
 * saved one is still "UTC"). Falls back to the settings defaults when nothing
 * is saved or the lookup fails, so a missing preference never breaks the page.
 */
export async function getUserFormatPrefs(
  session: SessionContext,
): Promise<UserFormatPrefs> {
  try {
    const [[prefs], ctx] = await Promise.all([
      db
        .select({
          dateFormat: userPreferences.dateFormat,
          numberFormat: userPreferences.numberFormat,
        })
        .from(userPreferences)
        .where(eq(userPreferences.userId, session.user.id)),
      getToolContext(session),
    ]);
    return {
      dateFormat: toUserDateFormat(prefs?.dateFormat),
      numberFormat:
        prefs?.numberFormat === "us" || prefs?.numberFormat === "fr"
          ? prefs.numberFormat
          : "eu",
      timeZone: ctx.timeZone,
    };
  } catch {
    return {
      dateFormat: toUserDateFormat(null),
      numberFormat: "eu",
      timeZone: "UTC",
    };
  }
}
