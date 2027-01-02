import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createOpenAI } from "@ai-sdk/openai";
import { LIVE_CASES } from "./conversations";
import {
  MAX_MODEL_CALLS,
  limitModelCalls,
  runCase,
} from "./conversations-runner";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

/**
 * A real model, so it costs money: `test:live` with OPENROUTER_API_KEY (LIVE_MODEL, default Haiku 5.5).
 * Pass is 3 of 3 runs; after one miss, 5 more runs must all pass.
 */
const RUNS = 3;
const RERUNS = 5;
const apiKey = process.env.OPENROUTER_API_KEY;
const modelId = process.env.LIVE_MODEL ?? "anthropic/claude-haiku-5.5";

let tokens = 0;

describe("live conversations", () => {
  beforeAll(() => {
    if (!apiKey) {
      throw new Error("Set OPENROUTER_API_KEY to run the live conversations");
    }
  });

  const limited = limitModelCalls(
    createOpenAI({
      apiKey: apiKey ?? "missing",
      baseURL: "https://openrouter.ai/api/v1",
    }).chat(modelId),
    MAX_MODEL_CALLS,
  );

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
