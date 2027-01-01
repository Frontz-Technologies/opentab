import "server-only";
import { eq } from "drizzle-orm";
import { userPreferences, users } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { SessionContext } from "@/lib/session";
import { toUserDateFormat, type UserFormatPrefs } from "@/lib/user-format";

/**
 * Returns the user's saved date and number format plus the time zone to render
 * them in (the company's while the user's is "UTC"). Falls back to settings
 * defaults on missing prefs or error.
 */
export async function getUserFormatPrefs(
  session: SessionContext,
): Promise<UserFormatPrefs> {
  try {
    const [[prefs], [user]] = await Promise.all([
      db
        .select({
          dateFormat: userPreferences.dateFormat,
          numberFormat: userPreferences.numberFormat,
        })
        .from(userPreferences)
        .where(eq(userPreferences.userId, session.user.id)),
      db
        .select({ timezone: users.timezone })
        .from(users)
        .where(eq(users.id, session.user.id)),
    ]);
    return {
      dateFormat: toUserDateFormat(prefs?.dateFormat),
      numberFormat: prefs?.numberFormat ?? "eu",
      timeZone:
        user && user.timezone !== "UTC" ? user.timezone : session.org.timeZone,
    };
  } catch {
    return {
      dateFormat: toUserDateFormat(null),
      numberFormat: "eu",
      timeZone: "UTC",
    };
  }
}
