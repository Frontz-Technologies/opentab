import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { organisations } from "@opentab/db/schema";

/** The organisation's currency, or null when there is none to go by. */
export async function orgCurrencyOf(
  db: Db,
  orgId: string,
): Promise<string | null> {
  const [org] = await db
    .select({ currency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.currency ?? null;
}
