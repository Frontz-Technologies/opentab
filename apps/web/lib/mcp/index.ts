/**
 * MCP sign-in side: config, OAuth server options for auth-server.ts, consent.
 * Read-only, scope `mcp:read`, off unless FEATURE_MCP=on.
 */
export { isMcpEnabled, getMcpConfig } from "./config";
export type { McpConfig } from "./config";
export { buildMcpAuthOptions, mcpAuthOptions, MCP_SCOPE } from "./auth-plugins";
export { isClientDocumentUrlAllowed } from "./client-url-policy";
export { canUseMcp, describeConsent } from "./consent";
export type { RoleLoader } from "./role-lookup";
export type { ConsentView, ConsentParams, ConsentClient } from "./consent";
export { createMcpPost } from "./serve";
export type { McpRouteDeps } from "./serve";
export { listConnections, revokeConnection } from "./connections";
export type { ConnectedApp } from "./connections";
