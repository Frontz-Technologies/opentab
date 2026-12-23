import { and, eq } from "drizzle-orm";
import { oauthClient, oauthConsent, orgMemberships } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inUser } from "@/lib/tenancy";
import { isDemoUserClosed } from "@/lib/demo/account";
import { MCP_SCOPE } from "./auth-plugins";
import { canUseMcp } from "./consent";

export type AccessResult =
  | { ok: true; userId: string; clientId: string }
  | { ok: false; status: 401 | 403; reason: string };

/**
 * Tokens cannot be revoked, so each call re-checks: a consent holding mcp:read,
 * client not disabled, membership with role owner/admin/accountant. Missing:
 * 401 (client asks again). Role: 403. Only verified sub and azp are trusted.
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
  return inUser(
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

      if (await isDemoUserClosed(userId, db)) {
        return { ok: false, status: 401, reason: "demo off" };
      }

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
      return { ok: true, userId, clientId };
    },
    { base, readOnly: true },
  );
}
