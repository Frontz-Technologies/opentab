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
 * Better Auth options that turn the app into the OAuth server for the MCP
 * endpoint. Only called when the feature flag is on.
 *
 * - Client identity is a Client ID Metadata Document: no registration
 *   endpoint, nothing stored until a user consents. The document is fetched
 *   with the library's own transport (public addresses only, address pinned,
 *   no redirects).
 * - Tokens are signed JWTs with the MCP resource as audience. They live ten
 *   minutes; the route re-checks consent and membership on every call.
 * - `/token` of the jwt plugin is off, so a session cannot be turned into
 *   something the MCP route would accept.
 * - Refresh tokens rotate and may not be reused (interval 0).
 * - Only roles that may connect an app can start or answer an authorize
 *   request. The consent page shows the same refusal, but the check that
 *   counts is `checkAccess` on every call; this hook only stops the common
 *   paths early. (A sign-in that continues a stored request does not pass
 *   through it, and gets a code that `checkAccess` then refuses.)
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
 * What `auth-server.ts` spreads into its options: nothing while the flag is
 * off (no plugin is registered), the full set when on. A bad public URL
 * switches the feature off with a log line, so sign-in keeps working.
 */
export function mcpAuthOptions(
  env: Record<string, string | undefined> = process.env,
  loadRole: RoleLoader = loadMembershipRole,
) {
  return isMcpEnabled(env)
    ? buildMcpAuthOptions(getMcpConfig(env), loadRole)
    : {};
}
