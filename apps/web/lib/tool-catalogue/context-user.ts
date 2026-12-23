import { eq } from "drizzle-orm";
import { orgMemberships, organisations, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db } from "@/lib/db";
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
  const conn: Db = testDb ?? db;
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
  if (!org || !user) return null;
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
