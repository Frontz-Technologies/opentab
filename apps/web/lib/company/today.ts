import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { todayInZone } from "@/lib/iso-date";

/** The company's day (YYYY-MM-DD), in its country's time zone; UTC where the country names none. */
export async function companyToday(
  db: Db,
  orgId: string,
  now: Date = new Date(),
): Promise<string> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  // Imported late: lib/country leads back into lib/inbox, which calls this.
  const { getCountryProvider } = await import("@/lib/country");
  return todayInZone(
    now,
    getCountryProvider(org.countryCode).defaultTimeZone ?? "UTC",
  );
}
