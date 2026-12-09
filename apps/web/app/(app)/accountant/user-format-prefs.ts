import "server-only";
import { eq } from "drizzle-orm";
import { userPreferences, users } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { toUserDateFormat, type UserFormatPrefs } from "@/lib/user-format";

/**
 * The user's saved date format, number format and time zone. Falls back to
 * the settings defaults (`DD/MM/YYYY`, `eu`, UTC) when nothing is saved or
 * the lookup fails, so a missing preference never breaks the page.
 */
export async function getUserFormatPrefs(
  userId: string,
): Promise<UserFormatPrefs> {
  const fallback: UserFormatPrefs = {
    dateFormat: toUserDateFormat(null),
    numberFormat: "eu",
    timeZone: "UTC",
  };
  try {
    const [[prefs], [user]] = await Promise.all([
      db
        .select({
          dateFormat: userPreferences.dateFormat,
          numberFormat: userPreferences.numberFormat,
        })
        .from(userPreferences)
        .where(eq(userPreferences.userId, userId)),
      db
        .select({ timezone: users.timezone })
        .from(users)
        .where(eq(users.id, userId)),
    ]);
    return {
      dateFormat: toUserDateFormat(prefs?.dateFormat),
      numberFormat:
        prefs?.numberFormat === "us" || prefs?.numberFormat === "fr"
          ? prefs.numberFormat
          : "eu",
      timeZone: user?.timezone ?? "UTC",
    };
  } catch {
    return fallback;
  }
}
