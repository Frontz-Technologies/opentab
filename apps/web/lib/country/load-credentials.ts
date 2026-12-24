import type { Db } from "@opentab/db";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { and, eq } from "drizzle-orm";

export async function loadCredentials(
  db: Db,
  orgId: string,
  countryCode: string,
  kind: string,
) {
  const [cred] = await db
    .select()
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, orgId),
        eq(countryIntegrationCredentials.countryCode, countryCode),
        eq(countryIntegrationCredentials.kind, kind),
        eq(countryIntegrationCredentials.isActive, true),
      ),
    );
  return cred;
}
