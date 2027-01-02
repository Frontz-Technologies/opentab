import { createHash } from "node:crypto";
import { APIError, type createAuthMiddleware } from "better-auth/api";

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];
type Adapter = HookContext["context"]["adapter"];

/**
 * Default storage format: SHA-256, base64url, no padding. Set explicitly so the
 * refresh check finds the same row the library does.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

/**
 * Ends every token a client holds for one user: access tokens first (they point
 * at their refresh token), then refresh tokens. Used when a consent goes away.
 */
async function endClientTokens(
  adapter: Adapter,
  userId: string,
  clientId: string,
): Promise<void> {
  const where = [
    { field: "userId", value: userId },
    { field: "clientId", value: clientId },
  ];
  await adapter.deleteMany({ model: "oauthAccessToken", where });
  await adapter.deleteMany({ model: "oauthRefreshToken", where });
}

function invalidGrant(): APIError {
  return new APIError("BAD_REQUEST", {
    error_description: "invalid refresh token",
    error: "invalid_grant",
  });
}

/**
 * A refresh token is valid only while the user's consent exists and is not
 * newer than the token, whatever removed the consent.
 */
export async function refuseRefreshWithoutConsent(
  ctx: HookContext,
): Promise<void> {
  const body = ctx.body as Record<string, unknown> | undefined;
  if (body?.grant_type !== "refresh_token") return;
  const { client_id: bodyClientId, refresh_token: refreshToken } = body;
  // The library's checks answer odd input. A client may authenticate by
  // assertion, so use the token row's client id.
  if (typeof refreshToken !== "string") return;

  const adapter = ctx.context.adapter;
  const row = await adapter.findOne<{
    id: string;
    userId: string;
    clientId: string;
    createdAt: Date;
  }>({
    model: "oauthRefreshToken",
    where: [{ field: "token", value: hashToken(refreshToken) }],
  });
  if (!row) return;
  // A different client sent it: the library refuses that itself.
  if (typeof bodyClientId === "string" && bodyClientId !== row.clientId) return;
  const clientId = row.clientId;

  const consent = await adapter.findOne<{ createdAt: Date }>({
    model: "oauthConsent",
    where: [
      { field: "userId", value: row.userId },
      { field: "clientId", value: clientId },
    ],
  });
  if (!consent) {
    await endClientTokens(adapter, row.userId, clientId);
    throw invalidGrant();
  }
  // Older than the current consent: a leftover. Whole seconds, so the same
  // second passes, as a fresh connect does.
  if (new Date(row.createdAt) < new Date(consent.createdAt)) {
    await adapter.deleteMany({
      model: "oauthAccessToken",
      where: [{ field: "refreshId", value: row.id }],
    });
    await adapter.deleteMany({
      model: "oauthRefreshToken",
      where: [{ field: "id", value: row.id }],
    });
    throw invalidGrant();
  }
}
