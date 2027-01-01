import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { countryZone } from "@/lib/country/client";
import { todayInZone } from "@/lib/iso-date";

/** The company's time zone, its country's for now. */
export async function companyZone(db: Db, orgId: string): Promise<string> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");
  return countryZone(org.countryCode);
}

/** The company's day (YYYY-MM-DD) at `now`. */
export async function companyToday(
  db: Db,
  orgId: string,
  now: Date = new Date(),
): Promise<string> {
  return todayInZone(now, await companyZone(db, orgId));
}
