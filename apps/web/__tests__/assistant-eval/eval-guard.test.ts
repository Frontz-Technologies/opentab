import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APICallError, generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { EvalCapError, capMicros, guardModel } from "./eval-guard";
import { scripted } from "./eval-mock";

// The mock model's id is "mock-model-id": $2 and $10 per million tokens.
const PRICES = JSON.stringify({
  "mock-model-id": { input: 2, output: 10 },
});

beforeEach(() => {
  process.env.AI_MODEL_PRICES = PRICES;
});
afterEach(() => {
  delete process.env.AI_MODEL_PRICES;
});

describe("capMicros", () => {
  it.each([
    [undefined, 2_000_000],
    ["", 2_000_000],
    ["abc", 2_000_000],
    ["-3", 2_000_000],
    ["3", 3_000_000],
    ["50", 5_000_000],
  ])("%j gives %i", (raw, micros) => {
    expect(capMicros(raw)).toBe(micros);
  });
});

describe("call limit", () => {
  it("counts every call, retries and throwing calls included", async () => {
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({
          message: "busy",
          url: "x",
          requestBodyValues: {},
          statusCode: 503,
          isRetryable: true,
        });
      },
    });
    const guarded = guardModel(failing, { capMicros: 5_000_000 });
    await expect(
      generateText({ model: guarded.model, prompt: "hi", maxRetries: 1 }),
    ).rejects.toThrow();
    expect(guarded.calls()).toBe(2);
  }, 15_000);

  it("refuses the call after the limit, without calling the model", async () => {
    const inner = scripted("ok");
    const guarded = guardModel(inner, { capMicros: 5_000_000, maxCalls: 2 });
    await generateText({ model: guarded.model, prompt: "a" });
    await generateText({ model: guarded.model, prompt: "b" });
    await expect(
      generateText({ model: guarded.model, prompt: "c", maxRetries: 0 }),
    ).rejects.toMatchObject({ reason: "calls" });
    expect(inner.doGenerateCalls).toHaveLength(2);
  });
});

describe("cost cap", () => {
  it("stops before the call that could pass the cap", async () => {
    const inner = scripted("ok");
    // The full output allowance alone costs 1,500 x $10 = 15,000 micros.
    const guarded = guardModel(inner, { capMicros: 10_000 });
    const run = generateText({ model: guarded.model, prompt: "a" });
    await expect(run).rejects.toBeInstanceOf(EvalCapError);
    await expect(run).rejects.toMatchObject({ reason: "cost" });
    expect(inner.doGenerateCalls).toHaveLength(0);
  });

  it("adds what earlier calls cost", async () => {
    const inner = scripted("ok");
    // One call: 15,000 worst case, 10 x 2 + 5 x 10 = 70 micros spent.
    const guarded = guardModel(inner, { capMicros: 15_050 });
    await generateText({ model: guarded.model, prompt: "a" });
    expect(guarded.spentMicros()).toBe(70);
    await expect(
      generateText({ model: guarded.model, prompt: "b", maxRetries: 0 }),
    ).rejects.toMatchObject({ reason: "cost" });
    expect(inner.doGenerateCalls).toHaveLength(1);
  });

  it("refuses a model with no price before any call", async () => {
    process.env.AI_MODEL_PRICES = "{}";
    const inner = scripted("ok");
    const guarded = guardModel(inner, { capMicros: 5_000_000 });
    await expect(
      generateText({ model: guarded.model, prompt: "a", maxRetries: 0 }),
    ).rejects.toMatchObject({ reason: "price" });
    expect(inner.doGenerateCalls).toHaveLength(0);
  });

  it("limits the output of each call to 1,500 tokens", async () => {
    const inner = scripted("ok");
    const guarded = guardModel(inner, { capMicros: 5_000_000 });
    await generateText({ model: guarded.model, prompt: "a" });
    expect(inner.doGenerateCalls[0].maxOutputTokens).toBe(1500);
  });
});
