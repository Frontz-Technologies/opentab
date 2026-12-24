import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import type { Db } from "@opentab/db";
import { getBudgetMicros, getModelPrices } from "./config";
import {
  AiBudgetExceededError,
  AiConfigError,
  AiDemoUnavailableError,
} from "./errors";
import {
  answerBytes,
  answerCounter,
  withEstimate,
  type Usage,
} from "./estimate";
import { createRecorder, type Status } from "./record";
import { deploymentSpendMicros, isDemoOrganisation } from "./store";

type Model = Parameters<typeof wrapLanguageModel>[0]["model"];
export type UsageFeature =
  "chat" | "extraction" | "import_match" | "connection_test";

export type UsageMeta = {
  orgId: string;
  feature: UsageFeature;
  keySource: "deployment" | "org";
  /** Read when the call ends, so a caller may set it after the model is built. */
  threadId?: string | null;
};

/** The caller stopped the call (signal fired, custom reason too) or it timed out. */
const wasAborted = (error: unknown, signal?: AbortSignal) =>
  signal?.aborted === true ||
  (error instanceof Error && /^(Abort|Timeout)Error$/.test(error.name));

/**
 * Wraps a model so every call is checked against the monthly budget first and
 * written to `ai_usage` after it ends. Only the deployment key is budgeted.
 * The check is a read before the call: calls already running when the budget
 * is reached still finish. A demo organisation has no deployment key without
 * a budget.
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
    if (budget === null) {
      // The operator's key is never open to a demo organisation without a limit.
      if (await isDemoOrganisation(meta.orgId, deps.base)) {
        throw new AiDemoUnavailableError();
      }
      return;
    }
    if (!getModelPrices()[modelId]) throw new AiConfigError();
    const spent = await deploymentSpendMicros(meta.orgId, deps.base);
    if (spent >= budget) throw new AiBudgetExceededError();
  }

  const record = createRecorder(model, meta, deps.base);

  /** A call that was aborted or timed out may be billed for its input: store the estimate. Other failures before the start cost 0. */
  async function recordFailure(
    error: unknown,
    params: Parameters<typeof withEstimate>[1],
  ) {
    if (wasAborted(error, params.abortSignal))
      await record("aborted", undefined, (u) => withEstimate(u, params, 0));
    else await record("error");
  }

  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v4",
    async wrapGenerate({ doGenerate, params }) {
      await assertWithinBudget();
      try {
        const result = await doGenerate();
        await record("ok", result.usage, (u) =>
          withEstimate(
            u,
            params,
            result.content.reduce((n, part) => n + answerBytes(part), 0),
          ),
        );
        return result;
      } catch (error) {
        // A sent request that was aborted or timed out may be billed for its input.
        await recordFailure(error, params);
        throw error;
      }
    },
    async wrapStream({ doStream, params }) {
      await assertWithinBudget();
      let started: Awaited<ReturnType<typeof doStream>>;
      try {
        started = await doStream();
      } catch (error) {
        await recordFailure(error, params);
        throw error;
      }
      let done = false;
      let failed = false;
      // A stream that failed counts as aborted when the caller's signal fired.
      const outcome = (sawFinish: boolean): Status => {
        if (!failed) return sawFinish ? "ok" : "aborted";
        return params.abortSignal?.aborted ? "aborted" : "error";
      };
      // Without reported totals the provider still charged: store an estimate.
      const answer = answerCounter();
      const finish = async (status: Status, usage?: Usage) => {
        if (done) return;
        done = true;
        await record(status, usage, (u) =>
          withEstimate(u, params, answer.get()),
        );
      };
      const reader = started.stream.getReader();
      const stream = new ReadableStream<
        Exclude<Awaited<ReturnType<typeof reader.read>>["value"], undefined>
      >({
        async pull(controller) {
          try {
            const { done: ended, value } = await reader.read();
            if (ended) {
              await finish(outcome(false));
              controller.close();
              return;
            }
            answer.add(value);
            if (value.type === "error") failed = true;
            if (value.type === "finish") {
              await finish(outcome(true), value.usage);
            }
            controller.enqueue(value);
          } catch (error) {
            await finish(
              wasAborted(error, params.abortSignal) ? "aborted" : "error",
            );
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
