import "server-only";
import type { SessionContext } from "@/lib/session";
import { toUserDateFormat, type UserFormatPrefs } from "@/lib/user-format";

/** The user's date and number format, and the company's zone to render in. */
export async function getUserFormatPrefs(
  session: SessionContext,
): Promise<UserFormatPrefs> {
  return {
    dateFormat: toUserDateFormat(session.user.dateFormat),
    numberFormat: session.user.numberFormat ?? "eu",
    timeZone: session.org.timeZone,
  };
}
