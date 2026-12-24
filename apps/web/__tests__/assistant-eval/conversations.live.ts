import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LIVE_CASES } from "./conversations";
import { runCase } from "./conversations-runner";
import { capMicros, guardModel } from "./eval-guard";
import { createEvalModel } from "./eval-model";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

/**
 * Live conversations: a real model, so they cost money and run only with
 * `pnpm --filter @opentab/web test:live`. Pass is 3 of 3 runs; after one miss
 * the case runs 5 more times and all 5 must pass.
 * Set EVAL_BASE_URL, EVAL_MODEL and EVAL_API_KEY: the model is built by the
 * app's provider factory. EVAL_COST_CAP_USD sets the spend cap (default 2, at
 * most 5). The scheduled run uses `eval-set.live.ts` and its gates.
 */
const RUNS = 3;
const RERUNS = 5;

let tokens = 0;

describe("live conversations", () => {
  let limited: ReturnType<typeof guardModel>;
  let modelId = "";

  beforeAll(() => {
    const model = createEvalModel(process.env);
    modelId = model.modelId;
    limited = guardModel(model, {
      capMicros: capMicros(process.env.EVAL_COST_CAP_USD),
    });
  });

  afterAll(() =>
    console.log(
      `live run: ${limited.calls()} model calls, ${tokens} tokens, ${modelId}`,
    ),
  );

  for (const c of LIVE_CASES) {
    it(`${c.id} ${c.title}`, { timeout: 300_000 }, async () => {
      const once = async () => {
        const run = await runCase(limited.model, c);
        tokens += run.tokens;
        return run.failures;
      };
      const first: string[][] = [];
      for (let i = 0; i < RUNS && first.length < 2; i++) {
        const f = await once();
        if (f.length > 0) first.push(f);
      }
      // One miss in the first runs is forgiven only if 5 more all pass.
      const again: string[][] = [];
      for (let i = 0; i < RERUNS && first.length === 1; i++) {
        const f = await once();
        if (f.length > 0) again.push(f);
      }
      const misses = first.length === 1 ? again : first;
      expect(misses, `${c.id} failures`).toEqual([]);
    });
  }
});
