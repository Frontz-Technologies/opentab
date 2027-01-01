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
import { createLogger } from "@/lib/logging";
import { isDemoModeEnabled } from "./reset";

const log = createLogger("demo");

/** Set once a check in this process found a real person at the demo address. */
let addressVerifiedReal = false;
let addressRecheck: Promise<boolean> | null = null;
let authContext: AuthContextLike | null = null;

/** `demoClosedPlugin` hands over Better Auth's context for the recheck. */
export function rememberAuthContext(ctx: AuthContextLike): void {
  authContext = ctx;
}

/**
 * Whether the demo address is known to hold a real person. Checks again until it
 * knows, one at a time; a failed check, or no auth context yet, answers no.
 */
async function demoAddressIsRealPerson(): Promise<boolean> {
  if (addressVerifiedReal) return true;
  addressRecheck ??= (async () => {
    try {
      if (!authContext) throw new Error("auth is not set up");
      await closeDemoAccount(authContext);
    } catch (error) {
      log.error("could not check the demo address", { error });
    }
    return addressVerifiedReal;
    // Cleared after the assignment, also when the check fails without waiting.
  })().finally(() => {
    addressRecheck = null;
  });
  return addressRecheck;
}

/**
 * The demo account works only while the demo is on. It is the user the server
 * marked `isDemo`: an organisation holding sample data (`isDemo`) says nothing
 * about its users, and a changed address does not unmark the user. An unmarked
 * user at the demo address is trusted only after a check found a real person,
 * and is refused until then. Nobody else costs a query.
 */
export async function isDemoAccountClosed(
  user: { isDemo?: boolean | null; email?: string | null } | null | undefined,
): Promise<boolean> {
  if (isDemoModeEnabled() || !user) return false;
  if (user.isDemo === true) return true;
  if (!isDemoAddress(user.email)) return false;
  return !(await demoAddressIsRealPerson());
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
    .select({ isDemo: users.isDemo, email: users.email })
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

/** The part of Better Auth's context that the demo address check reads. */
type AddressContext = {
  internalAdapter: {
    findUserByEmail: (
      email: string,
      options: { includeAccounts: true },
    ) => Promise<{
      user: { id: string; isDemo?: boolean | null };
      accounts: { providerId: string; password?: string | null }[];
    } | null>;
    updateUser: (id: string, data: { isDemo: true }) => Promise<unknown>;
  };
  password: {
    verify: (input: { hash: string; password: string }) => Promise<boolean>;
  };
};

/**
 * What the demo address holds: nobody, the demo account (marked, or a
 * leftover one that still has the public password: it gets marked), or a real
 * person, who is left alone.
 */
export async function checkDemoAddress(
  ctx: AddressContext,
): Promise<"free" | "demo" | "taken"> {
  const found = await ctx.internalAdapter.findUserByEmail(DEMO_USER.email, {
    includeAccounts: true,
  });
  if (!found) return "free";
  if (found.user.isDemo === true) return "demo";
  const hash = found.accounts.find(
    (a) => a.providerId === "credential",
  )?.password;
  if (
    hash &&
    (await ctx.password.verify({ hash, password: DEMO_USER.password }))
  ) {
    await ctx.internalAdapter.updateUser(found.user.id, { isDemo: true });
    return "demo";
  }
  return "taken";
}

/** The part of Better Auth's context that `closeDemoAccount` reads. */
type AuthContextLike = AddressContext & {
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
  if ((await checkDemoAddress(ctx)) === "taken") addressVerifiedReal = true;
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
