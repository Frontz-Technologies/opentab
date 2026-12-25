/**
 * MCP sign-in side: config, OAuth server options for auth-server.ts, consent.
 * Scope `mcp:read`, and `mcp:write` once offered; off unless FEATURE_MCP=on.
 */
export { isMcpEnabled, getMcpConfig } from "./config";
export type { McpConfig } from "./config";
export {
  buildMcpAuthOptions,
  mcpAuthOptions,
  MCP_SCOPE,
  MCP_WRITE_SCOPE,
  OFFERED_SCOPES,
} from "./auth-plugins";
export { isClientDocumentUrlAllowed } from "./client-url-policy";
export { canUseMcp, describeConsent, urlHost } from "./consent";
export type { RoleLoader } from "./role-lookup";
export type { ConsentView, ConsentParams, ConsentClient } from "./consent";
export { checkAccess } from "./access";
export { guardRequest, MAX_BODY_BYTES } from "./guard";
export { listConnections, revokeConnection } from "./connections";
export type { ConnectedApp } from "./connections";
