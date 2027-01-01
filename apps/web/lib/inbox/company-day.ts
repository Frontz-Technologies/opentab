import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { todayInZone } from "@/lib/iso-date";

/** The company's stored time zone. */
export async function companyZone(db: Db, orgId: string): Promise<string> {
  const [org] = await db
    .select({ timeZone: organisations.timeZone })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");
  return org.timeZone;
}

/** The company's day (YYYY-MM-DD) at `now`. */
export async function companyToday(
  db: Db,
  orgId: string,
  now: Date = new Date(),
): Promise<string> {
  return todayInZone(now, await companyZone(db, orgId));
}
