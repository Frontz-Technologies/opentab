import { describe, it, expect, vi, beforeEach } from "vitest";

const { creators, sentinelFetch, mockCreatePinnedFetch } = vi.hoisted(() => {
  const sentinelFetch = () => "sentinel-fetch";
  const model = (label: string) => ({
    specificationVersion: "v4" as const,
    provider: label,
    modelId: "m",
    supportedUrls: {},
  });
  const make = (label: string) => {
    const chat = vi.fn(() => model(`${label}.chat`));
    const call = Object.assign(
      vi.fn(() => model(label)),
      { chat },
    );
    return { create: vi.fn(() => call), call, chat };
  };
  return {
    creators: {
      openai: make("openai"),
      anthropic: make("anthropic"),
      google: make("google"),
    },
    sentinelFetch,
    mockCreatePinnedFetch: vi.fn(() => sentinelFetch),
  };
});

vi.mock("@ai-sdk/openai", () => ({ createOpenAI: creators.openai.create }));
vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: creators.anthropic.create,
}));
vi.mock("@ai-sdk/google", () => ({
  createGoogleGenerativeAI: creators.google.create,
}));
vi.mock("@/lib/ai/pinned-fetch", () => ({
  createPinnedFetch: mockCreatePinnedFetch,
}));
vi.mock("@/lib/ai-usage", () => ({
  meteredModel: (model: unknown) => model,
}));

import { createAiProvider } from "@/lib/ai/provider";

const USAGE = { orgId: "o", feature: "chat", keySource: "org" } as const;

describe("createAiProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    [undefined, "openai", "https://openrouter.ai/api/v1", false],
    ["", "openai", "https://openrouter.ai/api/v1", false],
    [
      "https://openrouter.ai/api/v1",
      "openai",
      "https://openrouter.ai/api/v1",
      false,
    ],
    ["https://api.openai.com/v1", "openai", "https://api.openai.com/v1", false],
    [
      "https://eu.api.openai.com/v1",
      "openai",
      "https://eu.api.openai.com/v1",
      false,
    ],
    [
      "https://api.anthropic.com/v1",
      "anthropic",
      "https://api.anthropic.com/v1",
      false,
    ],
    [
      "https://generativelanguage.googleapis.com/v1beta",
      "google",
      "https://generativelanguage.googleapis.com/v1beta",
      false,
    ],
    ["https://api.mistral.ai/v1", "openai", "https://api.mistral.ai/v1", true],
    [
      "https://llm.example.com/v1",
      "openai",
      "https://llm.example.com/v1",
      true,
    ],
    [
      "https://api.anthropic.com/v1/x",
      "openai",
      "https://api.anthropic.com/v1/x",
      true,
    ],
  ] as const)(
    "%s uses the %s package at %s (chat completions: %s) with the pinned fetch",
    (baseUrl, pkg, baseURL, chatCompletions) => {
      createAiProvider("k", "m", baseUrl, USAGE);

      expect(creators[pkg].create).toHaveBeenCalledWith({
        apiKey: "k",
        baseURL,
        fetch: sentinelFetch,
      });
      expect(creators[pkg].chat).toHaveBeenCalledTimes(chatCompletions ? 1 : 0);
      expect(creators[pkg].call).toHaveBeenCalledTimes(chatCompletions ? 0 : 1);
      for (const other of Object.keys(creators)) {
        if (other !== pkg) {
          expect(
            creators[other as keyof typeof creators].create,
          ).not.toHaveBeenCalled();
        }
      }
    },
  );

  it("gives the pinned fetch the organisation of the usage", () => {
    createAiProvider("k", "m", "https://llm.example.com/v1", {
      ...USAGE,
      orgId: "org-7",
    });

    expect(mockCreatePinnedFetch).toHaveBeenCalledWith("org-7");
  });
});
