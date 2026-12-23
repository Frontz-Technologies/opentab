import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { computeCostMicros } from "./config";
import type { Usage } from "./estimate";
import type { UsageMeta } from "./metered-model";
import { insertUsage } from "./store";

const log = createLogger("ai-usage");

export type Status = "ok" | "error" | "aborted";

/** Writes one `ai_usage` row; a failed write is logged and never fails the call. */
export function createRecorder(
  model: { provider: string; modelId: string },
  meta: UsageMeta,
  base?: Db,
) {
  /** `fill` adds the estimate to the reported usage; if it throws, the reported totals are stored and the rest is 0. */
  return async function record(
    status: Status,
    reported?: Usage,
    fill?: (reported?: Usage) => Usage,
  ): Promise<void> {
    let usage = reported;
    try {
      if (fill) usage = fill(reported);
    } catch (error) {
      log.error("ai_usage.estimate_failed", {
        orgId: meta.orgId,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    const tokens = {
      input: usage?.inputTokens.total ?? 0,
      cachedInput: usage?.inputTokens.cacheRead ?? 0,
      output: usage?.outputTokens.total ?? 0,
    };
    try {
      await insertUsage(
        {
          orgId: meta.orgId,
          feature: meta.feature,
          provider: model.provider,
          model: model.modelId,
          keySource: meta.keySource,
          inputTokens: tokens.input,
          cachedInputTokens: tokens.cachedInput,
          outputTokens: tokens.output,
          reasoningTokens: usage?.outputTokens.reasoning ?? 0,
          costMicros: computeCostMicros(model.modelId, tokens),
          status,
          threadId: meta.threadId ?? null,
        },
        base,
      );
    } catch (error) {
      // No payload is logged.
      log.error("ai_usage.record_failed", {
        orgId: meta.orgId,
        feature: meta.feature,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  };
}
