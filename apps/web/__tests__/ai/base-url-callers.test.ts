import { beforeEach, describe, expect, it, vi } from "vitest";

// AC-3: chat, receipt extraction and import matching hand the configured
// base URL to the provider, and capability lookup learns about custom
// endpoints. Everything below the provider call is mocked.

const mocks = vi.hoisted(() => ({
  createAiProvider: vi.fn(),
  getModelCapabilities: vi.fn(),
  getAiSettingsSecret: vi.fn(),
  generateObject: vi.fn(),
  streamText: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("ai", () => ({
  generateObject: mocks.generateObject,
  generateText: vi.fn(),
  streamText: mocks.streamText,
  convertToModelMessages: async (m: unknown) => m,
  isStepCount: (n: number) => ({ type: "stepCount", count: n }),
  NoObjectGeneratedError: class extends Error {
    static isInstance() {
      return false;
    }
  },
}));
vi.mock("@/lib/ai/provider", () => ({
  createAiProvider: mocks.createAiProvider,
}));
vi.mock("@/lib/actions/ai-settings", () => ({
  getAiSettingsSecret: mocks.getAiSettingsSecret,
  isAiChatEnabled: async () => true,
  getModelCapabilities: mocks.getModelCapabilities,
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/ai/tools", () => ({ createTools: () => ({}) }));
vi.mock("@/lib/ai/system-prompt", () => ({ getSystemPrompt: async () => "s" }));
vi.mock("@/lib/ai/rate-limiter", () => ({
  aiRateLimiter: { check: () => ({ allowed: true, remaining: 1 }) },
}));

const BASE_URL = "https://llm.example.com/v1";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_FEATURE_AI_CHAT = "on";
  process.env.FEATURE_AI_EXTRACTION = "on";
  mocks.createAiProvider.mockReturnValue({ provider: "mock" });
  mocks.getModelCapabilities.mockResolvedValue({
    text: true,
    image: true,
    file: false,
  });
});

describe("base URL reaches the provider", () => {
  it("chat route", async () => {
    mocks.getSession.mockResolvedValue({
      user: { id: "u", name: "A", email: "a@example.com", locale: "en" },
      org: { id: "org-1", countryCode: "GR" },
      role: "owner",
    });
    mocks.getAiSettingsSecret.mockResolvedValue({
      apiKey: "k",
      model: "m",
      baseUrl: BASE_URL,
    });
    mocks.streamText.mockReturnValue({
      toUIMessageStreamResponse: () => new Response("ok"),
    });

    const { POST } = await import("@/app/api/ai/chat/route");
    const res = await POST(
      new Request("http://localhost/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ messages: [] }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.createAiProvider).toHaveBeenCalledWith("k", "m", BASE_URL);
  });

  it("receipt extraction, including the capability lookup", async () => {
    mocks.generateObject.mockResolvedValue({ object: { vendorName: "A" } });

    const { extractReceiptData } = await import("@/lib/expenses/ai-extraction");
    await extractReceiptData(
      Buffer.from("x"),
      "application/pdf",
      "k",
      "m",
      [],
      BASE_URL,
    );

    expect(mocks.getModelCapabilities).toHaveBeenCalledWith("m", BASE_URL);
    expect(mocks.createAiProvider).toHaveBeenCalledWith("k", "m", BASE_URL);
  });

  it("import column matching", async () => {
    mocks.generateObject.mockResolvedValue({ object: { matches: [] } });

    const { getAiColumnMatches } = await import("@/lib/import/core/ai-match");
    await getAiColumnMatches({
      apiKey: "k",
      baseUrl: BASE_URL,
      model: "m",
      entityKey: "invoices",
      fields: [{ name: "total", required: true }],
      unmappedHeaders: ["#"],
      samplesByHeader: { "#": ["1"] },
    });

    expect(mocks.createAiProvider).toHaveBeenCalledWith("k", "m", BASE_URL);
  });

  it("stays on the default endpoint when no base URL is set", async () => {
    mocks.generateObject.mockResolvedValue({ object: { vendorName: "A" } });

    const { extractReceiptData } = await import("@/lib/expenses/ai-extraction");
    await extractReceiptData(Buffer.from("x"), "image/png", "k", "m");

    expect(mocks.getModelCapabilities).toHaveBeenCalledWith("m", undefined);
    expect(mocks.createAiProvider).toHaveBeenCalledWith("k", "m", undefined);
  });
});
