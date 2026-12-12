/**
 * Tool catalogue: read-only tools that answer business questions from the
 * same queries as the report pages. Every caller (chat, MCP, dashboard
 * widgets) goes through `executeTool`, so the numbers are identical.
 *
 * Every output carries `meta` (currency, period basis, as-of time, sources,
 * last sync). Strings that come from third-party documents pass through
 * `sanitizeUntrusted`; outputs are validated against `untrustedText`, so a
 * tool that forgets fails its own tests.
 */
export type {
  ToolContext,
  ToolDefinition,
  CatalogueTool,
  ToolErrorCode,
} from "./types";
export { ToolError, defineCatalogueTool } from "./types";
export { executeTool, runCatalogueTool } from "./run";
export { catalogueTools, getCatalogueTool } from "./registry";
export { toAiSdkTools } from "./adapters/ai-sdk";
export { buildToolContext, getToolContext, todayForSession } from "./context";
export { getToolContextForUser } from "./context-user";
export { registerCatalogueTools } from "./adapters/mcp";
export {
  resolvePeriod,
  todayInZone,
  monthsBetween,
  yearEarlier,
} from "./period";
export type { PeriodPreset, ResolvedPeriod } from "./period";
export { sanitizeUntrusted, untrustedText } from "./sanitize";
export { metaSchema, buildMeta } from "./meta";
export type { Meta } from "./meta";
