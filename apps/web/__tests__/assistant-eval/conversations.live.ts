import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createOpenAI } from "@ai-sdk/openai";
import { LIVE_CASES } from "./conversations";
import { MAX_MODEL_CALLS, runCase } from "./conversations-runner";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

/**
 * Live conversations: a real model, so they cost money and run only with
 * `pnpm --filter @opentab/web test:live`. Pass is 3 of 3 runs; after one miss
 * the case runs 5 more times and all 5 must pass.
 * Set OPENROUTER_API_KEY; LIVE_MODEL picks the model (default Haiku 5.5).
 */
const RUNS = 3;
const RERUNS = 5;
const apiKey = process.env.OPENROUTER_API_KEY;
const modelId = process.env.LIVE_MODEL ?? "anthropic/claude-haiku-5.5";

let calls = 0;
let tokens = 0;

describe("live conversations", () => {
  beforeAll(() => {
    if (!apiKey) {
      throw new Error("Set OPENROUTER_API_KEY to run the live conversations");
    }
  });

  const model = createOpenAI({
    apiKey: apiKey ?? "missing",
    baseURL: "https://openrouter.ai/api/v1",
  }).chat(modelId);

  afterAll(() =>
    console.log(`live run: ${calls} model calls, ${tokens} tokens, ${modelId}`),
  );

  for (const c of LIVE_CASES) {
    it(`${c.id} ${c.title}`, { timeout: 300_000 }, async () => {
      const once = async () => {
        if (calls >= MAX_MODEL_CALLS)
          throw new Error("model call limit reached");
        const run = await runCase(model, c);
        calls += run.modelCalls;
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
