import "server-only";
import { saleErrorKey } from "@/lib/invoicing/client";
import { authorizeSession } from "@/lib/permissions";
import { formatUserDate } from "@/lib/user-format";
import { getUserFormatPrefs } from "../accountant/user-format-prefs";

/**
 * The refusal of `keyOf`, with the dates of a closed period in the user's
 * format. An expense passes its own `keyOf`.
 */
export async function saleRefusal(
  error: Parameters<typeof saleErrorKey>[0],
  keyOf: typeof saleErrorKey = saleErrorKey,
): Promise<ReturnType<typeof saleErrorKey>> {
  const refusal = keyOf(error);
  if (!refusal.start || !refusal.end) return refusal;
  const session = await authorizeSession("books.write");
  if (!session) return refusal;
  const { dateFormat } = await getUserFormatPrefs(session);
  const day = (iso: string) =>
    formatUserDate(new Date(`${iso}T00:00:00Z`), {
      dateFormat,
      timeZone: "UTC",
    });
  return { ...refusal, start: day(refusal.start), end: day(refusal.end) };
}
