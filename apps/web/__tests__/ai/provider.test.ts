import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockCreateOpenAI,
  mockProviderFn,
  mockChatFn,
  mockCreatePinnedFetch,
  sentinelFetch,
} = vi.hoisted(() => {
  const sentinelFetch = () => "sentinel-fetch";
  const mockChatFn = vi.fn(() => ({ kind: "chat" as const }));
  const mockProviderFn = Object.assign(
    vi.fn(() => ({ kind: "responses" as const })),
    { chat: mockChatFn },
  );
  const mockCreateOpenAI = vi.fn(() => mockProviderFn);
  const mockCreatePinnedFetch = vi.fn(() => sentinelFetch);
  return {
    mockCreateOpenAI,
    mockProviderFn,
    mockChatFn,
    mockCreatePinnedFetch,
    sentinelFetch,
  };
});

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: mockCreateOpenAI,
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

  it("uses the OpenRouter URL and the default model call without a baseUrl", () => {
    const result = createAiProvider("k", "gpt-4", undefined, USAGE);

    expect(mockCreateOpenAI).toHaveBeenCalledWith({
      apiKey: "k",
      baseURL: "https://openrouter.ai/api/v1",
    });
    expect(mockProviderFn).toHaveBeenCalledWith("gpt-4");
    expect(mockChatFn).not.toHaveBeenCalled();
    expect(mockCreatePinnedFetch).not.toHaveBeenCalled();
    expect(result).toEqual({ kind: "responses" });
  });

  it("uses the chat model and the pinned fetch with a custom baseUrl", () => {
    const baseUrl = "https://llm.example.com/v1";
    const result = createAiProvider("k", "gpt-4", baseUrl, USAGE);

    expect(mockCreateOpenAI).toHaveBeenCalledWith({
      apiKey: "k",
      baseURL: baseUrl,
      fetch: sentinelFetch,
    });
    expect(mockChatFn).toHaveBeenCalledWith("gpt-4");
    expect(result).toEqual({ kind: "chat" });
  });

  it("gives the pinned fetch the organisation of the usage", () => {
    createAiProvider("k", "gpt-4", "https://llm.example.com/v1", {
      ...USAGE,
      orgId: "org-7",
    });

    expect(mockCreatePinnedFetch).toHaveBeenCalledWith("org-7");
  });

  it("treats an empty baseUrl like no baseUrl", () => {
    const result = createAiProvider("k", "gpt-4", "", USAGE);

    expect(mockCreateOpenAI).toHaveBeenCalledWith({
      apiKey: "k",
      baseURL: "https://openrouter.ai/api/v1",
    });
    expect(mockChatFn).not.toHaveBeenCalled();
    expect(result).toEqual({ kind: "responses" });
  });
});
