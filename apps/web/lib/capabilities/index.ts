/**
 * Shared capability layer: every action goes through `execute`, which checks
 * the surface, the permission and the input, runs a command in a transaction
 * (or as a dry run) and returns one `CapabilityResult`. Rules: AGENTS.md.
 */
export { defineCapability } from "./core/define";
export type {
  Capability,
  CapabilityDef,
  NamedCapability,
  Operation,
  Risk,
  Surface,
} from "./core/define";
export { defineEntity } from "./core/entities";
export type { EntityDef } from "./core/entities";
export {
  buildContext,
  contextForAgent,
  contextForMcp,
  contextForWeb,
  forThread,
  todayFor,
} from "./core/context";
export type {
  Actor,
  BuildContextInput,
  ExecutionContext,
  HandlerContext,
} from "./core/context";
export {
  CAPABILITY_ERROR_CODES,
  CapabilityError,
  issuesFromZod,
  toErrorDto,
} from "./core/errors";
export type {
  CapabilityErrorCode,
  CapabilityErrorDto,
  CapabilityIssue,
  CapabilityResult,
} from "./core/errors";
export { createExecutor } from "./core/executor";
export type { ExecuteOptions } from "./core/executor";
export { execute, runAction } from "./core/execute";
export { formDataToObject } from "./form-data";
export { hashInput } from "./core/input-hash";
export { defineRegistry } from "./core/registry";
export type { Registry } from "./core/registry";
export { registry, getCapability } from "./registry";
export type { CapabilityName, CapabilityOutput } from "./registry";
export { toAiSdkTools } from "./adapters/ai-sdk";
export { createGenericTools } from "./tools/definitions";
export { registerCapabilityTools } from "./adapters/mcp";
export { createMcpPost } from "./adapters/mcp-route";
export type { McpRouteDeps } from "./adapters/mcp-route";
export {
  createProposals,
  editProposal,
  outcomeOf,
  propose,
  runProposal,
  viewOf,
  withdrawOpen,
} from "./proposals";
export type { Outcome, ProposalStatus, ProposalView } from "./proposals";

// The one reader of a document with its lines, taxes and submissions; the PDF reads it.
export { viewOf as documentViewOf } from "./areas/documents/view";
