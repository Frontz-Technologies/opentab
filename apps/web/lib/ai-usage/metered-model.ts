import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { computeCostMicros, getBudgetMicros, getModelPrices } from "./config";
import { AiBudgetExceededError, AiConfigError } from "./errors";
import { partBytes, promptBytes, tokensFromBytes } from "./estimate";
import { deploymentSpendMicros, insertUsage } from "./store";

const log = createLogger("ai-usage");

type Model = Parameters<typeof wrapLanguageModel>[0]["model"];
/** The parts of the v4 usage object that are stored. */
type Usage = {
  inputTokens: { total: number | undefined; cacheRead: number | undefined };
  outputTokens: { total: number | undefined; reasoning: number | undefined };
};

export type UsageFeature =
  "chat" | "extraction" | "import_match" | "connection_test";

export type UsageMeta = {
  orgId: string;
  feature: UsageFeature;
  keySource: "deployment" | "org";
  /** Read when the call ends, so a caller may set it after the model is built. */
  threadId?: string | null;
};

type Status = "ok" | "error" | "aborted";

/**
 * Wraps a model so every call is checked against the monthly budget first and
 * written to `ai_usage` after it ends. Only the deployment key is budgeted.
 * The check is a read before the call: calls already running when the budget
 * is reached still finish.
 */
export function meteredModel(
  model: Model,
  meta: UsageMeta,
  deps: { base?: Db } = {},
): Model {
  const modelId = model.modelId;

  async function assertWithinBudget(): Promise<void> {
    if (meta.keySource !== "deployment") return;
    const budget = getBudgetMicros();
    if (budget === null) return;
    if (!getModelPrices()[modelId]) throw new AiConfigError();
    const spent = await deploymentSpendMicros(meta.orgId, deps.base);
    if (spent >= budget) throw new AiBudgetExceededError();
  }

  async function record(status: Status, usage?: Usage): Promise<void> {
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
          model: modelId,
          keySource: meta.keySource,
          inputTokens: tokens.input,
          cachedInputTokens: tokens.cachedInput,
          outputTokens: tokens.output,
          reasoningTokens: usage?.outputTokens.reasoning ?? 0,
          costMicros: computeCostMicros(modelId, tokens),
          status,
          threadId: meta.threadId ?? null,
        },
        deps.base,
      );
    } catch (error) {
      // A failed write must not fail the user's call. No payload is logged.
      log.error("ai_usage.record_failed", {
        orgId: meta.orgId,
        feature: meta.feature,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  const isAbort = (error: unknown) =>
    error instanceof Error && error.name === "AbortError";

  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v4",
    async wrapGenerate({ doGenerate }) {
      await assertWithinBudget();
      try {
        const result = await doGenerate();
        await record("ok", result.usage);
        return result;
      } catch (error) {
        await record(isAbort(error) ? "aborted" : "error");
        throw error;
      }
    },
    async wrapStream({ doStream, params }) {
      await assertWithinBudget();
      let started: Awaited<ReturnType<typeof doStream>>;
      try {
        started = await doStream();
      } catch (error) {
        await record(isAbort(error) ? "aborted" : "error");
        throw error;
      }
      let done = false;
      let failed = false;
      let outputBytes = 0;
      // Without a usage report the provider still charged: store an estimate.
      const estimate = (): Usage => ({
        inputTokens: {
          total: tokensFromBytes(promptBytes(params)),
          cacheRead: undefined,
        },
        outputTokens: {
          total: tokensFromBytes(outputBytes),
          reasoning: undefined,
        },
      });
      const finish = async (status: Status, usage?: Usage) => {
        if (done) return;
        done = true;
        await record(status, usage ?? estimate());
      };
      const reader = started.stream.getReader();
      const stream = new ReadableStream<
        Awaited<
          ReturnType<typeof reader.read>
        > extends ReadableStreamReadResult<infer T>
          ? T
          : never
      >({
        async pull(controller) {
          try {
            const { done: ended, value } = await reader.read();
            if (ended) {
              await finish(failed ? "error" : "aborted");
              controller.close();
              return;
            }
            outputBytes += partBytes(value);
            if (value.type === "error") failed = true;
            if (value.type === "finish") {
              await finish(failed ? "error" : "ok", value.usage);
            }
            controller.enqueue(value);
          } catch (error) {
            await finish(isAbort(error) ? "aborted" : "error");
            controller.error(error);
          }
        },
        async cancel(reason) {
          await finish("aborted");
          await reader.cancel(reason);
        },
      });
      return { ...started, stream };
    },
  };

  return wrapLanguageModel({ model, middleware });
}
