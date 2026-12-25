import { and, desc, eq, sql } from "drizzle-orm";
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  orgMemberships,
  proposals,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { sanitizeUntrusted } from "@/lib/security";
import { urlHost } from "./consent";
import { MCP_WRITE_SCOPE } from "./scopes";
import { canGrantWrite } from "./write-consent";

export interface ConnectedApp {
  clientId: string;
  /** Sanitized, one line, at most 60 characters; the host when empty. */
  name: string;
  host: string;
  /** False when the client id is no address: its text is only cleaned and nothing vouches for it. */
  hostVerified: boolean;
  grantedAt: Date;
  /** Every consent row holds write, and the person's role may still write. */
  canSuggest: boolean;
}

/**
 * Rows are scoped by user id alone, not organisation. The app name comes from a
 * document anyone can publish: cleaned here, rendered as plain text.
 */
export async function listConnections(
  db: Db,
  userId: string,
): Promise<ConnectedApp[]> {
  const rows = await db
    .select({
      clientId: oauthConsent.clientId,
      name: oauthClient.name,
      grantedAt: oauthConsent.createdAt,
      scopes: oauthConsent.scopes,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, userId))
    .orderBy(desc(oauthConsent.createdAt));
  // The table has no unique key on (user, client): show an app once.
  // The role is read now: an owner who became an accountant is read only.
  const [member] = await db
    .select({ role: orgMemberships.role })
    .from(orgMemberships)
    .where(eq(orgMemberships.userId, userId))
    .limit(1);
  const mayWrite = canGrantWrite(member?.role ?? null, false);
  const writing = new Map<string, boolean>();
  for (const r of rows) {
    const has = r.scopes.includes(MCP_WRITE_SCOPE);
    writing.set(r.clientId, (writing.get(r.clientId) ?? true) && has);
  }
  const seen = new Set<string>();
  const apps: ConnectedApp[] = [];
  for (const r of rows) {
    if (seen.has(r.clientId)) continue;
    seen.add(r.clientId);
    const address = urlHost(r.clientId);
    const host = address ?? (sanitizeUntrusted(r.clientId, 60) || r.clientId);
    apps.push({
      clientId: r.clientId,
      name: sanitizeUntrusted(r.name ?? "", 60) || host,
      host,
      hostVerified: address !== null,
      grantedAt: r.grantedAt,
      canSuggest: mayWrite && writing.get(r.clientId) === true,
    });
  }
  return apps;
}

/**
 * Revokes access tokens, refresh tokens and consent, and withdraws the app's
 * open proposals, in one transaction: a failure leaves all in place, and a
 * rerun changes nothing. Tokens already issued stop at the per-call consent
 * check.
 */
export async function revokeConnection(
  db: Db,
  userId: string,
  clientId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const gone = await tx
      .delete(oauthAccessToken)
      .where(
        and(
          eq(oauthAccessToken.userId, userId),
          eq(oauthAccessToken.clientId, clientId),
        ),
      )
      .returning({ id: oauthAccessToken.id });
    const refresh = await tx
      .delete(oauthRefreshToken)
      .where(
        and(
          eq(oauthRefreshToken.userId, userId),
          eq(oauthRefreshToken.clientId, clientId),
        ),
      )
      .returning({ id: oauthRefreshToken.id });
    const consent = await tx
      .delete(oauthConsent)
      .where(
        and(
          eq(oauthConsent.userId, userId),
          eq(oauthConsent.clientId, clientId),
        ),
      )
      .returning({ id: oauthConsent.id });
    // After the consent is gone, so nothing new can follow the withdrawal.
    const withdrawn = await tx
      .update(proposals)
      .set({ status: "withdrawn", decidedAt: sql`now()` })
      .where(
        and(
          eq(proposals.userId, userId),
          eq(proposals.channel, "mcp"),
          eq(proposals.mcpClientId, clientId),
          eq(proposals.status, "pending"),
        ),
      )
      .returning({ id: proposals.id });
    return gone.length + refresh.length + consent.length + withdrawn.length > 0;
  });
}
