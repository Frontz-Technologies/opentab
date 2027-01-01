import "server-only";
import type { SessionContext } from "@/lib/session";
import { contextForWeb } from "@/lib/web-context";
import { toUserDateFormat, type UserFormatPrefs } from "@/lib/user-format";

/**
 * The user's saved date and number format plus the time zone to render them in
 * (country default while the saved zone is "UTC"; UTC when that lookup fails).
 */
export async function getUserFormatPrefs(
  session: SessionContext,
): Promise<UserFormatPrefs> {
  let timeZone = "UTC";
  try {
    timeZone = (await contextForWeb()).org.timeZone;
  } catch {
    // The page still renders its dates.
  }
  return {
    dateFormat: toUserDateFormat(session.user.dateFormat),
    numberFormat: session.user.numberFormat ?? "eu",
    timeZone,
  };
}
