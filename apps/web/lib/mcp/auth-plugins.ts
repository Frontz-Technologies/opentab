import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { isClientDocumentUrlAllowed } from "./client-url-policy";
import { getMcpConfig, isMcpEnabled, type McpConfig } from "./config";
import { createClientSweeper } from "./client-cleanup";
import { canUseMcp } from "./consent";
import {
  endTokensWithConsent,
  hashToken,
  refuseRefreshWithoutConsent,
} from "./consent-tokens";
import { loadMembershipRole, type RoleLoader } from "./role-lookup";

/** The one scope a client can ask for: read-only access to the books. */
export const MCP_SCOPE = "mcp:read";

const ACCESS_TOKEN_SECONDS = 600;
const REFRESH_TOKEN_SECONDS = 14 * 24 * 60 * 60;
// Also the lifetime of the signed authorize request: a new user must be able
// to register and answer consent inside it. The code stays single-use.
const CODE_SECONDS = 300;

/**
 * Tokens are JWTs with the MCP resource as audience, ten minutes; the route
 * re-checks consent and membership on every call. jwt `/token` is off so a
 * session cannot become an MCP token; refresh tokens rotate, no reuse; metadata
 * fetch pins the address, no redirects. checkAccess is the real gate: a sign-in
 * resuming a stored request skips the role hook.
 */
export function buildMcpAuthOptions(
  config: McpConfig,
  loadRole: RoleLoader,
  fetchMetadata: typeof fetchClientMetadataResource = fetchClientMetadataResource,
) {
  const sweepIdleClients = createClientSweeper();
  return {
    // One value for issuer, metadata and token checks, never the request.
    baseURL: config.origin,
    disabledPaths: ["/token"],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/oauth2/token") {
          return refuseRefreshWithoutConsent(ctx);
        }
        if (ctx.path === "/oauth2/delete-consent") {
          return endTokensWithConsent(ctx);
        }
        if (ctx.path === "/oauth2/authorize") await sweepIdleClients(ctx);
        if (
          ctx.path !== "/oauth2/authorize" &&
          ctx.path !== "/oauth2/consent" &&
          ctx.path !== "/oauth2/continue"
        ) {
          return;
        }
        // No session yet: the authorize endpoint sends the user to sign in.
        const session = await getSessionFromCtx(ctx);
        if (!session) return;
        const role = await loadRole(session.user.id);
        if (!role || !canUseMcp(role)) {
          throw new APIError("FORBIDDEN", {
            message: "Your role cannot connect apps.",
          });
        }
      }),
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: config.resource,
        scopes: [MCP_SCOPE, "offline_access"],
        accessTokenExpiresIn: ACCESS_TOKEN_SECONDS,
        refreshTokenExpiresIn: REFRESH_TOKEN_SECONDS,
        refreshTokenReuseInterval: 0,
        storeTokens: { hash: hashToken },
        codeExpiresIn: CODE_SECONDS,
        // No signed-in user may create clients or resources by hand: clients
        // come only from their own documents, the resource from this config.
        clientPrivileges: () => false,
        resourcePrivileges: () => false,
      }),
      cimd({
        fetchClientMetadataResource: fetchMetadata,
        metadataProfile: "mcp-2026-07-28",
        isMetadataDocumentUrlAllowed: (url: string) =>
          isClientDocumentUrlAllowed(url, config.allowedClientHosts),
      }),
    ],
  };
}

/**
 * Returns no plugins while the flag is off; the full set when on. A bad public
 * URL disables the feature with a log line so sign-in works.
 */
export function mcpAuthOptions(
  env: Record<string, string | undefined> = process.env,
  loadRole: RoleLoader = loadMembershipRole,
) {
  return isMcpEnabled(env)
    ? buildMcpAuthOptions(getMcpConfig(env), loadRole)
    : {};
}
