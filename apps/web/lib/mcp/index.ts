/**
 * MCP sign-in side: config, OAuth server options for auth-server.ts, consent.
 * Read-only, scope `mcp:read`, off unless FEATURE_MCP=on.
 */
export { isMcpEnabled, getMcpConfig } from "./config";
export type { McpConfig } from "./config";
export { buildMcpAuthOptions, mcpAuthOptions, MCP_SCOPE } from "./auth-plugins";
export { isClientDocumentUrlAllowed } from "./client-url-policy";
export { canUseMcp, describeConsent, urlHost } from "./consent";
export type { RoleLoader } from "./role-lookup";
export type { ConsentView, ConsentParams, ConsentClient } from "./consent";
export { checkAccess } from "./access";
export { guardRequest, MAX_BODY_BYTES } from "./guard";
export { listConnections, revokeConnection } from "./connections";
export type { ConnectedApp } from "./connections";
