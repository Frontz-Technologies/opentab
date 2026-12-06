import { jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { isClientDocumentUrlAllowed } from "./client-url-policy";
import { getMcpConfig, isMcpEnabled, type McpConfig } from "./config";

/** The one scope a client can ask for: read-only access to the books. */
export const MCP_SCOPE = "mcp:read";

const ACCESS_TOKEN_SECONDS = 600;
const REFRESH_TOKEN_SECONDS = 14 * 24 * 60 * 60;
const CODE_SECONDS = 60;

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
 */
export function buildMcpAuthOptions(
  config: McpConfig,
  fetchMetadata: typeof fetchClientMetadataResource = fetchClientMetadataResource,
) {
  return {
    disabledPaths: ["/token"],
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
 * throws here, so the app refuses to start.
 */
export function mcpAuthOptions(
  env: Record<string, string | undefined> = process.env,
) {
  return isMcpEnabled(env) ? buildMcpAuthOptions(getMcpConfig(env)) : {};
}
