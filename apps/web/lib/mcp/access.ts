import { and, eq } from "drizzle-orm";
import { oauthClient, oauthConsent, orgMemberships } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { MCP_SCOPE } from "./auth-plugins";
import { canUseMcp } from "./consent";

export type AccessResult =
  | { ok: true; userId: string; clientId: string }
  | { ok: false; status: 401 | 403; reason: string };

/**
 * Checks, against the database, that an already verified token may still be
 * used. Access tokens are signed and cannot be revoked, so this runs on every
 * call:
 *  - the user still has a consent for this client that holds `mcp:read`
 *    (deleting the consent ends access at once),
 *  - the client is not disabled,
 *  - the user is still a member of an organisation, with a role that may
 *    connect apps (owner, admin, accountant).
 * No consent, no client or no membership: 401, so the client asks the user
 * again. A role that may not connect: 403, because asking again would not help.
 * `sub` and `azp` come from the verified claims; nothing else is trusted.
 */
export async function checkAccess(
  claims: Record<string, unknown>,
  db: Db,
): Promise<AccessResult> {
  const userId = claims.sub;
  const clientId = claims.azp;
  if (typeof userId !== "string" || typeof clientId !== "string") {
    return { ok: false, status: 401, reason: "claims" };
  }

  const consents = await db
    .select({
      scopes: oauthConsent.scopes,
      updatedAt: oauthConsent.updatedAt,
      disabled: oauthClient.disabled,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(
      and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)),
    );
  // A token older than the consent was issued under an earlier grant (a
  // consent deleted and given again): refused. Compared by the second, as
  // `iat` has whole-second precision.
  const issuedAt = typeof claims.iat === "number" ? claims.iat * 1000 : 0;
  const granted = consents.some(
    (c) =>
      !c.disabled &&
      c.scopes.includes(MCP_SCOPE) &&
      issuedAt >= Math.floor(c.updatedAt.getTime() / 1000) * 1000,
  );
  if (!granted) return { ok: false, status: 401, reason: "no consent" };

  const [membership] = await db
    .select({ role: orgMemberships.role })
    .from(orgMemberships)
    .where(eq(orgMemberships.userId, userId))
    .limit(1);
  if (!membership) return { ok: false, status: 401, reason: "no membership" };
  if (!canUseMcp(membership.role)) {
    return { ok: false, status: 403, reason: "role" };
  }
  return { ok: true, userId, clientId };
}
