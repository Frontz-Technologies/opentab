import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";

/** Whether the organisation is a demo one (`organisations.is_demo`). */
export async function isDemoOrganisation(orgId: string): Promise<boolean> {
  return inOrg(
    { orgId },
    async (db) => {
      const [row] = await db
        .select({ isDemo: organisations.isDemo })
        .from(organisations)
        .where(eq(organisations.id, orgId))
        .limit(1);
      return row?.isDemo === true;
    },
    { readOnly: true },
  );
}
