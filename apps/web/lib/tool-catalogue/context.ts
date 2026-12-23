import { eq } from "drizzle-orm";
import { users } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { getCountryProvider } from "@/lib/country";
import type { SessionContext } from "@/lib/session";
import type { ToolContext } from "./types";
import { todayInZone } from "@/lib/reports";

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
  role: ToolContext["principal"]["role"];
  timeZone?: string | null;
  /** Used while the saved zone is still the column default, "UTC". */
  defaultTimeZone?: string | null;
  now?: () => Date;
  db?: ToolContext["db"];
}): ToolContext {
  return {
    principal: {
      orgId: input.orgId,
      userId: input.userId,
      role: input.role,
    },
    org: {
      countryCode: input.countryCode,
      locale: input.locale,
      baseCurrency: input.baseCurrency,
      timeZone: validZone(
        input.timeZone && input.timeZone !== "UTC"
          ? input.timeZone
          : (input.defaultTimeZone ?? input.timeZone),
      ),
    },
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
    defaultTimeZone: getCountryProvider(session.org.countryCode)
      .defaultTimeZone,
  });
}

/**
 * Today's date (YYYY-MM-DD) in the session's zone: saved zone, else country
 * default, else UTC. Used app-wide, not just by AI tools.
 */
export async function todayForSession(
  session: SessionContext,
): Promise<string> {
  const ctx = await getToolContext(session);
  return todayInZone(ctx.now(), ctx.org.timeZone);
}
