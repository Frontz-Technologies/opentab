/**
 * AI usage metering: one `ai_usage` row per model call and the monthly
 * deployment-key budget. Models are wrapped in `lib/ai/provider.ts`, which
 * every call site uses.
 */
import "server-only";

export { meteredModel } from "./metered-model";
export type { UsageFeature, UsageMeta } from "./metered-model";
export {
  AiBudgetExceededError,
  AiConfigError,
  AiDemoUnavailableError,
  findAiLimitError,
} from "./errors";
export type { AiLimitCode, AiLimitError } from "./errors";
export { assertAiUsageConfig, computeCostMicros } from "./config";
export { withEstimate } from "./estimate";
