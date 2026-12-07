import { eq } from "drizzle-orm";
import { orgMemberships } from "@opentab/db/schema";
import { db } from "@/lib/db";

/** Current role of a user in their organisation, read fresh from the database. */
export type RoleLoader = (userId: string) => Promise<string | null>;

export const loadMembershipRole: RoleLoader = async (userId) => {
  const [row] = await db
    .select({ role: orgMemberships.role })
    .from(orgMemberships)
    .where(eq(orgMemberships.userId, userId))
    .limit(1);
  return row?.role ?? null;
};
