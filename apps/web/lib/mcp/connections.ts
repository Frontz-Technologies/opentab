import { and, desc, eq } from "drizzle-orm";
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { sanitizeUntrusted } from "@/lib/tool-catalogue";

export interface ConnectedApp {
  clientId: string;
  /** Sanitized, one line, at most 60 characters; the host when empty. */
  name: string;
  host: string;
  grantedAt: Date;
}

function hostOf(clientId: string): string {
  try {
    return new URL(clientId).host || clientId;
  } catch {
    return clientId;
  }
}

/**
 * The apps this user has agreed to. These rows belong to the user, not to an
 * organisation, so the user id is the whole scope. The name comes from a
 * document anyone can publish: it is cleaned here and shown as plain text.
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
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, userId))
    .orderBy(desc(oauthConsent.createdAt));
  // The table has no unique key on (user, client): show an app once.
  const seen = new Set<string>();
  const apps: ConnectedApp[] = [];
  for (const r of rows) {
    if (seen.has(r.clientId)) continue;
    seen.add(r.clientId);
    const host = hostOf(r.clientId);
    apps.push({
      clientId: r.clientId,
      name: sanitizeUntrusted(r.name ?? "", 60) || host,
      host,
      grantedAt: r.grantedAt,
    });
  }
  return apps;
}

/**
 * Ends one app's access for one user, for good: its access tokens, its
 * refresh tokens and the consent go in one transaction, so a failure leaves
 * all of them in place and a second run changes nothing. Only this user's
 * rows for this client are touched. A token already handed out stops at the
 * per-call check, which needs the consent; a refresh needs the refresh token.
 */
export async function revokeConnection(
  db: Db,
  userId: string,
  clientId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(oauthAccessToken)
      .where(
        and(
          eq(oauthAccessToken.userId, userId),
          eq(oauthAccessToken.clientId, clientId),
        ),
      );
    await tx
      .delete(oauthRefreshToken)
      .where(
        and(
          eq(oauthRefreshToken.userId, userId),
          eq(oauthRefreshToken.clientId, clientId),
        ),
      );
    await tx
      .delete(oauthConsent)
      .where(
        and(
          eq(oauthConsent.userId, userId),
          eq(oauthConsent.clientId, clientId),
        ),
      );
  });
}
