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
export { canUseMcp, describeConsent, urlHost } from "./consent";
export { checkAccess } from "./access";
export { guardRequest, MAX_BODY_BYTES } from "./guard";
export { listConnections, revokeConnection } from "./connections";
