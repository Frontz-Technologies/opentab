import { afterEach, describe, expect, it, vi } from "vitest";
import { assertAiUsageConfig } from "@/lib/ai-usage/config";

afterEach(() => vi.unstubAllEnvs());

function thrown(models: string[]): Error {
  try {
    assertAiUsageConfig(models);
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a throw");
}

describe("assertAiUsageConfig", () => {
  it("accepts a clean environment", () => {
    vi.stubEnv("AI_MODEL_PRICES", "");
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "");
    expect(() => assertAiUsageConfig(["m1"])).not.toThrow();
  });

  it("rejects unparseable prices", () => {
    vi.stubEnv("AI_MODEL_PRICES", "not json");
    expect(thrown(["m1"]).message).toContain("AI_MODEL_PRICES");
  });

  it("rejects a price list with the wrong shape", () => {
    vi.stubEnv("AI_MODEL_PRICES", '{"m1":{"input":"x"}}');
    expect(thrown(["m1"]).message).toContain("AI_MODEL_PRICES");
  });

  it.each(["abc", "-5", "0"])("rejects the budget %s", (value) => {
    vi.stubEnv("AI_MODEL_PRICES", "");
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", value);
    expect(thrown(["m1"]).message).toContain("AI_MONTHLY_BUDGET_USD");
  });

  it("names only the unpriced model when a budget is set", () => {
    vi.stubEnv("AI_MODEL_PRICES", '{"m1":{"input":1,"output":2}}');
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "5");
    const err = thrown(["m1", "m2"]);
    expect(err.message).toContain("m2");
    expect(err.message).not.toContain("m1");
  });

  it("accepts a priced model when a budget is set", () => {
    vi.stubEnv("AI_MODEL_PRICES", '{"m1":{"input":1,"output":2}}');
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "5");
    expect(() => assertAiUsageConfig(["m1"])).not.toThrow();
  });

  it("accepts an unpriced model when no budget is set", () => {
    vi.stubEnv("AI_MODEL_PRICES", "");
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "");
    expect(() => assertAiUsageConfig(["m2"])).not.toThrow();
  });

  it("never repeats the env value", () => {
    vi.stubEnv("AI_MODEL_PRICES", '{"secret-model":{"input":"zzz"}}');
    expect(thrown(["m1"]).message).not.toContain("zzz");
  });
});
