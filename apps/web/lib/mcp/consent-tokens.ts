import { createHash } from "node:crypto";
import {
  APIError,
  getSessionFromCtx,
  type createAuthMiddleware,
} from "better-auth/api";

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];
type Adapter = HookContext["context"]["adapter"];

/**
 * How opaque tokens are stored. This is the library's default (SHA-256,
 * base64url, no padding); it is set explicitly so the refresh check below
 * finds the same row the library does.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

/**
 * Ends every token a client holds for one user: the access tokens first (they
 * point at their refresh token), then the refresh tokens. Used when a consent
 * goes away, so nothing from before it can work after a reconnect.
 */
export async function endClientTokens(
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
 * Runs before the token endpoint. A refresh token is good only while the
 * user's consent for that client exists and is not newer than the token.
 * Anything else ends the token and answers `invalid_grant`, whatever removed
 * the consent (the library's endpoint, our own disconnect, a manual delete).
 */
export async function refuseRefreshWithoutConsent(
  ctx: HookContext,
): Promise<void> {
  const body = ctx.body as Record<string, unknown> | undefined;
  if (body?.grant_type !== "refresh_token") return;
  const { client_id: bodyClientId, refresh_token: refreshToken } = body;
  // Missing or odd input: the library's own checks answer it. The client id
  // is not required in the body (a client may authenticate with an assertion),
  // so the row's own client is used below.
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
  // Issued before the consent that stands now: a leftover of an earlier one.
  // Both times are whole seconds, so a token from the same second as a new
  // consent passes; that is also the normal order of a fresh connect.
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

/**
 * Runs before the library's delete-consent endpoint: the user's own consent
 * is removed together with every token of that client. If the consent does
 * not exist or is not theirs, nothing is touched and the endpoint answers.
 */
export async function endTokensWithConsent(ctx: HookContext): Promise<void> {
  const id = (ctx.body as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string") return;
  const session = await getSessionFromCtx(ctx);
  if (!session) return;
  const adapter = ctx.context.adapter;
  const consent = await adapter.findOne<{ userId: string; clientId: string }>({
    model: "oauthConsent",
    where: [{ field: "id", value: id }],
  });
  if (!consent || consent.userId !== session.user.id) return;
  await endClientTokens(adapter, consent.userId, consent.clientId);
}
