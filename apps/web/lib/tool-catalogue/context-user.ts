import { eq } from "drizzle-orm";
import { orgMemberships, organisations, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inUser } from "@/lib/tenancy";
import { getCountryProvider } from "@/lib/country";
import { buildToolContext } from "./context";
import type { ToolContext } from "./types";

/**
 * Context for a user named by a verified MCP token, not a browser session. Null
 * when the user has no organisation or no longer exists.
 */
export async function getToolContextForUser(
  userId: string,
  testDb?: Db,
): Promise<ToolContext | null> {
  // One read-only scope for the token's user: the rows that name the user's
  // organisation, read before it is known.
  const found = await inUser(
    userId,
    async (conn) => {
      const [membership] = await conn
        .select()
        .from(orgMemberships)
        .where(eq(orgMemberships.userId, userId))
        .limit(1);
      if (!membership) return null;
      const [org] = await conn
        .select()
        .from(organisations)
        .where(eq(organisations.id, membership.orgId))
        .limit(1);
      const [user] = await conn
        .select({ locale: users.locale, timezone: users.timezone })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return org && user ? { membership, org, user } : null;
    },
    { base: testDb, readOnly: true },
  );
  if (!found) return null;
  const { membership, org, user } = found;
  return buildToolContext({
    userId,
    locale: user.locale,
    orgId: org.id,
    countryCode: org.countryCode ?? null,
    baseCurrency: org.defaultCurrency,
    role: membership.role as ToolContext["principal"]["role"],
    timeZone: user.timezone,
    defaultTimeZone: getCountryProvider(org.countryCode).defaultTimeZone,
    db: testDb,
  });
}
