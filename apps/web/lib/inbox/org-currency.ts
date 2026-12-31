import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { organisations } from "@opentab/db/schema";

/** The organisation's currency; throws when there is no such organisation. */
export async function orgCurrencyOf(db: Db, orgId: string): Promise<string> {
  const [org] = await db
    .select({ currency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");
  return org.currency;
}
