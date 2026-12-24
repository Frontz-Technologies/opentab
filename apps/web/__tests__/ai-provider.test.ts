import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const warnMock = vi.fn();

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    warn: warnMock,
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const fakeModel = (modelId: string) => ({
  specificationVersion: "v4",
  provider: "fake",
  modelId,
  supportedUrls: {},
});

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: (options: { baseURL?: string }) =>
    Object.assign(
      (model: string) => ({ ...fakeModel(model), realModelId: model }),
      {
        chat: (model: string) => ({
          chatModelId: model,
          baseURL: options.baseURL,
        }),
      },
    ),
}));

const meteredMock = vi.fn((model: unknown) => model);
vi.mock("@/lib/ai-usage", () => ({ meteredModel: meteredMock }));

vi.mock("@/lib/ai/mock-model", () => ({
  createMockChatModel: () => ({ specificationVersion: "v4" }),
}));

describe("createChatModel", () => {
  beforeEach(() => {
    warnMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the mock model when OPENTAB_E2E_MOCK_MODEL=1", async () => {
    vi.stubEnv("OPENTAB_E2E_MOCK_MODEL", "1");
    const { createChatModel } = await import("@/lib/ai/provider");
    const result = await createChatModel(
      "key",
      "openai/gpt-4.1-mini",
      undefined,
      { orgId: "o", feature: "chat", keySource: "org" },
    );

    expect(result).toHaveProperty("specificationVersion", "v4");
    expect(result).not.toHaveProperty("modelId", "openai/gpt-4.1-mini");
    expect(warnMock).toHaveBeenCalledTimes(1);
  });

  it("meters the mock model with the usage context", async () => {
    vi.stubEnv("OPENTAB_E2E_MOCK_MODEL", "1");
    meteredMock.mockClear();
    const usage = { orgId: "o", feature: "chat", keySource: "org" } as const;
    const { createChatModel } = await import("@/lib/ai/provider");
    await createChatModel("key", "m", undefined, usage);

    expect(meteredMock).toHaveBeenCalledWith(
      { specificationVersion: "v4" },
      usage,
    );
  });

  it.each(["", "0", "true", "on"])(
    "returns the real model when OPENTAB_E2E_MOCK_MODEL=%j",
    async (value) => {
      vi.stubEnv("OPENTAB_E2E_MOCK_MODEL", value);
      const { createChatModel } = await import("@/lib/ai/provider");
      const result = await createChatModel(
        "key",
        "openai/gpt-4.1-mini",
        undefined,
        { orgId: "o", feature: "chat", keySource: "org" },
      );

      expect(result).toHaveProperty("modelId", "openai/gpt-4.1-mini");
      expect(warnMock).not.toHaveBeenCalled();
    },
  );

  it("passes the base URL to the chat-completions model", async () => {
    delete process.env.OPENTAB_E2E_MOCK_MODEL;
    const { createChatModel } = await import("@/lib/ai/provider");
    const result = await createChatModel(
      "key",
      "m",
      "https://llm.example.com/v1",
      { orgId: "o", feature: "chat", keySource: "org" },
    );

    expect(result).toEqual({
      chatModelId: "m",
      baseURL: "https://llm.example.com/v1",
    });
  });

  it("ignores the base URL when the mock model is on", async () => {
    vi.stubEnv("OPENTAB_E2E_MOCK_MODEL", "1");
    const { createChatModel } = await import("@/lib/ai/provider");
    const result = await createChatModel(
      "key",
      "m",
      "https://llm.example.com/v1",
      { orgId: "o", feature: "chat", keySource: "org" },
    );

    expect(result).toHaveProperty("specificationVersion", "v4");
  });

  it("returns the real model when the variable is unset", async () => {
    delete process.env.OPENTAB_E2E_MOCK_MODEL;
    const { createChatModel } = await import("@/lib/ai/provider");
    const result = await createChatModel(
      "key",
      "openai/gpt-4.1-mini",
      undefined,
      { orgId: "o", feature: "chat", keySource: "org" },
    );

    expect(result).toHaveProperty("modelId", "openai/gpt-4.1-mini");
  });
});
