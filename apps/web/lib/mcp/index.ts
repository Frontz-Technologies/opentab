/**
 * MCP module: lets outside programs (Claude, ChatGPT, the MCP Inspector)
 * read the user's books after the user agrees. Off unless `FEATURE_MCP=on`.
 *
 * This part is the sign-in side: configuration, the OAuth server options
 * for `auth-server.ts`, and the consent helpers. Nothing here writes data,
 * and the only scope is `mcp:read`.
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
