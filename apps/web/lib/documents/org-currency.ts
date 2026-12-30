import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";

/** The organisation's currency, or null when there is none to go by. */
export async function orgCurrencyOf(
  orgId: string,
  conn: Db = db,
): Promise<string | null> {
  const [org] = await conn
    .select({ currency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.currency ?? null;
}
