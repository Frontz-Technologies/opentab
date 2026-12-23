import "server-only";
import { eq } from "drizzle-orm";
import { userPreferences } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { SessionContext } from "@/lib/session";
import { getToolContext } from "@/lib/tool-catalogue";
import { toUserDateFormat, type UserFormatPrefs } from "@/lib/user-format";

/**
 * Returns the user's saved date and number format plus the time zone to render
 * them in (country default while the saved zone is "UTC"). Falls back to
 * settings defaults on missing prefs or error.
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
      timeZone: ctx.org.timeZone,
    };
  } catch {
    return {
      dateFormat: toUserDateFormat(null),
      numberFormat: "eu",
      timeZone: "UTC",
    };
  }
}
