import { and, eq } from "drizzle-orm";
import {
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
  orgMemberships,
  session,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inUser } from "@/lib/tenancy";
import { DEMO_USER } from "./data-pool";
import { isDemoModeEnabled } from "./reset";

/**
 * The demo account works only while the demo is on. It is the one user the
 * server marked `isDemo`: an organisation holding sample data (`isDemo`) says
 * nothing about its users, and a changed address does not unmark the user.
 */
export function isDemoAccountClosed(
  user: { isDemo?: boolean | null } | null | undefined,
): boolean {
  return !isDemoModeEnabled() && user?.isDemo === true;
}

/** Whether the user is the shared demo account. */
export async function isDemoUser(userId: string, db: Db): Promise<boolean> {
  const [row] = await db
    .select({ isDemo: users.isDemo })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.isDemo === true;
}

/**
 * Whether the organisation belongs to the demo account while the demo is off.
 * Call it inside a scope for that organisation. Its share links stop working.
 */
export async function isDemoOrgClosed(db: Db, orgId: string): Promise<boolean> {
  if (isDemoModeEnabled()) return false;
  const [row] = await db
    .select({ id: users.id })
    .from(orgMemberships)
    .innerJoin(users, eq(users.id, orgMemberships.userId))
    .where(and(eq(orgMemberships.orgId, orgId), eq(users.isDemo, true)))
    .limit(1);
  return row !== undefined;
}

/** `isDemoAccountClosed` for a user id; reads the row only while the demo is off. */
export async function isDemoUserClosed(
  userId: string,
  db: Db,
): Promise<boolean> {
  if (isDemoModeEnabled()) return false;
  const [row] = await db
    .select({ isDemo: users.isDemo })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return isDemoAccountClosed(row);
}

/** Whether `email` is the address only the demo account may hold. */
export function isDemoAddress(email: string | null | undefined): boolean {
  return (
    typeof email === "string" && email.trim().toLowerCase() === DEMO_USER.email
  );
}

/** The part of Better Auth's context that `closeDemoAccount` reads. */
type AuthContextLike = {
  adapter: {
    findMany: <T extends Record<string, unknown>>(query: {
      model: string;
      where: { field: string; value: boolean }[];
    }) => Promise<T[]>;
  };
};

/**
 * At start with the demo off: ends the demo user's sessions and tokens, so a
 * cookie or token from an earlier run answers nothing.
 */
export async function closeDemoAccount(ctx: AuthContextLike): Promise<void> {
  if (isDemoModeEnabled()) return;
  const demoUsers = await ctx.adapter.findMany<{ id: string }>({
    model: "user",
    where: [{ field: "isDemo", value: true }],
  });
  for (const { id } of demoUsers) {
    await inUser(id, async (db) => {
      await db.delete(session).where(eq(session.userId, id));
      await db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, id));
      await db
        .delete(oauthRefreshToken)
        .where(eq(oauthRefreshToken.userId, id));
      await db.delete(oauthConsent).where(eq(oauthConsent.userId, id));
    });
  }
}
