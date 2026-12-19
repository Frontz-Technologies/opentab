/**
 * Read-only tools answering business questions from the report pages' queries.
 * All callers go through executeTool, so numbers match across surfaces.
 * Third-party strings pass through sanitizeUntrusted before output.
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
