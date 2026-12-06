import { eq } from "drizzle-orm";
import { orgMemberships, organisations, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db } from "@/lib/db";
import type { SessionContext } from "@/lib/session";
import type { ToolContext } from "./types";

function validZone(zone: string | null | undefined): string {
  if (!zone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

/** Pure builder; other callers (MCP) pass their own user and org. */
export function buildToolContext(input: {
  userId: string;
  locale: string;
  orgId: string;
  countryCode: string | null;
  baseCurrency: string;
  role: ToolContext["role"];
  timeZone?: string | null;
  now?: () => Date;
  db?: ToolContext["db"];
}): ToolContext {
  return {
    orgId: input.orgId,
    userId: input.userId,
    role: input.role,
    countryCode: input.countryCode,
    locale: input.locale,
    baseCurrency: input.baseCurrency,
    timeZone: validZone(input.timeZone),
    now: input.now ?? (() => new Date()),
    db: input.db,
  };
}

/** Context for the signed-in user; reads `users.timezone` once. */
export async function getToolContext(
  session: SessionContext,
): Promise<ToolContext> {
  const [row] = await db
    .select({ timezone: users.timezone })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);
  return buildToolContext({
    userId: session.user.id,
    locale: session.user.locale,
    orgId: session.org.id,
    countryCode: session.org.countryCode,
    baseCurrency: session.org.defaultCurrency,
    role: session.role,
    timeZone: row?.timezone,
  });
}
