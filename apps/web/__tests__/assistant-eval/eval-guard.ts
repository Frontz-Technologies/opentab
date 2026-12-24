import {
  defaultSettingsMiddleware,
  wrapLanguageModel,
  type LanguageModelMiddleware,
} from "ai";
import { computeCostMicros, withEstimate } from "@/lib/ai-usage";

/** Most model calls in one run of the whole set, retries and failed calls included. */
const MAX_MODEL_CALLS = 200;
/** Most output tokens in one call, thinking included; a reply cut here is a miss with its own reason. */
const MAX_OUTPUT_TOKENS = 4000;
const DEFAULT_CAP_USD = 2;
// A Sonnet run costs about $2.60 (plan estimate), so its default is the hard limit.
const SONNET_CAP_USD = 5;
const MANUAL_CAP_USD = 5;

/** A cap stopped the run: the result is "incomplete", never a pass rate. */
export class EvalCapError extends Error {
  constructor(readonly reason: "calls" | "cost" | "price") {
    super(`evaluation stopped: ${reason} cap`);
    this.name = "EvalCapError";
  }
}

/**
 * The spend cap in micro-dollars from `EVAL_COST_CAP_USD`: $2 by default, $5
 * for a Sonnet model, never more than $5 whatever is asked; a bad value gives
 * the default.
 */
export function capMicros(raw: string | undefined, modelId = ""): number {
  const usd = Number(raw);
  const fallback = /sonnet/i.test(modelId) ? SONNET_CAP_USD : DEFAULT_CAP_USD;
  const wanted = raw?.trim() && usd > 0 ? usd : fallback;
  return Math.round(Math.min(wanted, MANUAL_CAP_USD) * 1_000_000);
}

type Model = Parameters<typeof wrapLanguageModel>[0]["model"];
type Params = Parameters<typeof withEstimate>[1];

/**
 * Caps the calls and the spend of one run. Before each call it adds what is
 * spent so far, the estimated input and the full output allowance; if that
 * passes the cap, the call is not made. A model with no price cannot be
 * capped and is refused.
 */
export function guardModel(
  model: Model,
  opts: { capMicros: number; maxCalls?: number },
) {
  const maxCalls = opts.maxCalls ?? MAX_MODEL_CALLS;
  let calls = 0;
  let spent = 0;

  function before(params: Params): number {
    if (calls >= maxCalls) throw new EvalCapError("calls");
    const input = withEstimate(undefined, params, 0).inputTokens.total ?? 0;
    const worst = computeCostMicros(model.modelId, {
      input,
      cachedInput: 0,
      output: MAX_OUTPUT_TOKENS,
    });
    if (worst === null) throw new EvalCapError("price");
    if (spent + worst > opts.capMicros) throw new EvalCapError("cost");
    calls++;
    return worst;
  }

  const guard: LanguageModelMiddleware = {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      const worst = before(params);
      const result = await doGenerate();
      const usage = withEstimate(result.usage, params, 0);
      spent +=
        computeCostMicros(model.modelId, {
          input: usage.inputTokens.total ?? 0,
          cachedInput: usage.inputTokens.cacheRead ?? 0,
          output: usage.outputTokens.total ?? MAX_OUTPUT_TOKENS,
        }) ?? worst;
      return result;
    },
    wrapStream: async ({ doStream, params }) => {
      // The usage of a stream is known only at its end: charge the worst case.
      spent += before(params);
      return doStream();
    },
  };

  return {
    calls: () => calls,
    spentMicros: () => spent,
    model: wrapLanguageModel({
      model,
      middleware: [
        defaultSettingsMiddleware({
          settings: { maxOutputTokens: MAX_OUTPUT_TOKENS },
        }),
        guard,
      ],
    }),
  };
}
