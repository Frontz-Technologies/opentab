import "server-only";
import { eq } from "drizzle-orm";
import { userPreferences } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { FormatMoneyOptions } from "@/lib/currency";

/** The user's number format; "eu" when none is stored or the lookup fails. */
export async function getUserNumberFormat(
  userId: string,
): Promise<FormatMoneyOptions["numberFormat"]> {
  try {
    const [row] = await db
      .select({ numberFormat: userPreferences.numberFormat })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId));
    return row?.numberFormat ?? "eu";
  } catch {
    return "eu";
  }
}
