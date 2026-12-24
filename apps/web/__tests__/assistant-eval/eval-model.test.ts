import { describe, expect, it } from "vitest";
import { createEvalModel } from "./eval-model";

const env = {
  EVAL_API_KEY: "test-key-not-real",
  EVAL_MODEL: "claude-haiku-5-5",
  EVAL_BASE_URL: "https://api.anthropic.com/v1",
};

describe("createEvalModel", () => {
  it("builds the model with the app's factory: a known address gets its own package", () => {
    const model = createEvalModel(env);
    expect(model.modelId).toBe("claude-haiku-5-5");
    expect(model.provider).toMatch(/^anthropic/);
  });

  it("uses the Responses-format package for OpenAI, as the app does", () => {
    const model = createEvalModel({
      ...env,
      EVAL_BASE_URL: "https://api.openai.com/v1",
      EVAL_MODEL: "gpt-test",
    });
    expect(model.provider).toMatch(/^openai\.responses/);
  });

  it.each(["EVAL_API_KEY", "EVAL_MODEL", "EVAL_BASE_URL"])(
    "names %s when it is missing, without a value",
    (name) => {
      expect(() => createEvalModel({ ...env, [name]: undefined })).toThrow(
        `Set ${name} to run the evaluation`,
      );
    },
  );
});
