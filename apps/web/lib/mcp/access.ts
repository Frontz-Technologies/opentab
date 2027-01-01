import { and, eq } from "drizzle-orm";
import {
  oauthClient,
  oauthConsent,
  orgMemberships,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inUser } from "@/lib/tenancy";
import { isDemoAccountClosed } from "@/lib/demo";
import { MCP_SCOPE } from "./auth-plugins";
import { MCP_WRITE_SCOPE } from "./scopes";
import { canUseMcp } from "./consent";
import { canGrantWrite } from "./write-consent";

export type AccessResult =
  | { ok: true; userId: string; clientId: string; canWrite: boolean }
  | { ok: false; status: 401 | 403; reason: string };

/**
 * Tokens cannot be revoked, so each call re-checks: a consent holding mcp:read,
 * client not disabled, membership with role owner/admin/accountant. Missing:
 * 401 (client asks again). Role: 403. Only verified sub, azp and scope are
 * trusted. `canWrite` is the token's scope and every consent row of the client
 * together, for a role that may write: a consent narrowed after the token, or a
 * refresh token older than the consent, never gives more than the person saw.
 */
export async function checkAccess(
  claims: Record<string, unknown>,
  base?: Db,
): Promise<AccessResult> {
  const userId = claims.sub;
  const clientId = claims.azp;
  if (typeof userId !== "string" || typeof clientId !== "string") {
    return { ok: false, status: 401, reason: "claims" };
  }

  // One read-only scope for the token's user: consent and client rows have no
  // organisation, and the membership is found by the user.
  let account: { isDemo: boolean | null; email: string } | undefined;
  const access = await inUser(
    userId,
    async (db): Promise<AccessResult> => {
      const consents = await db
        .select({
          scopes: oauthConsent.scopes,
          updatedAt: oauthConsent.updatedAt,
          disabled: oauthClient.disabled,
        })
        .from(oauthConsent)
        .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
        .where(
          and(
            eq(oauthConsent.userId, userId),
            eq(oauthConsent.clientId, clientId),
          ),
        );
      // A token older than the consent predates the current grant: refused. Compare
      // by the second, since iat has whole-second precision.
      const issuedAt = typeof claims.iat === "number" ? claims.iat * 1000 : 0;
      const granted = consents.some(
        (c) =>
          !c.disabled &&
          c.scopes.includes(MCP_SCOPE) &&
          issuedAt >= Math.floor(c.updatedAt.getTime() / 1000) * 1000,
      );
      if (!granted) return { ok: false, status: 401, reason: "no consent" };

      [account] = await db
        .select({ isDemo: users.isDemo, email: users.email })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      const [membership] = await db
        .select({ role: orgMemberships.role })
        .from(orgMemberships)
        .where(eq(orgMemberships.userId, userId))
        .limit(1);
      if (!membership)
        return { ok: false, status: 401, reason: "no membership" };
      if (!canUseMcp(membership.role)) {
        return { ok: false, status: 403, reason: "role" };
      }
      const tokenScopes =
        typeof claims.scope === "string" ? claims.scope.split(" ") : [];
      const canWrite =
        tokenScopes.includes(MCP_WRITE_SCOPE) &&
        consents.every((c) => c.scopes.includes(MCP_WRITE_SCOPE)) &&
        canGrantWrite(membership.role, account?.isDemo === true);
      return { ok: true, userId, clientId, canWrite };
    },
    { base, readOnly: true },
  );
  // Outside the scope: the demo address check opens its own.
  if (await isDemoAccountClosed(account)) {
    return { ok: false, status: 401, reason: "demo off" };
  }
  return access;
}
