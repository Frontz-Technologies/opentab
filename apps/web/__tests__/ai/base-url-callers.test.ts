import { beforeEach, describe, expect, it, vi } from "vitest";

// Receipt extraction and import matching pass the configured base URL to the
// provider; capability lookup learns about custom endpoints. Provider calls
// mocked.

const mocks = vi.hoisted(() => ({
  createAiProvider: vi.fn(),
  getModelCapabilities: vi.fn(),
  generateObject: vi.fn(),
}));

vi.mock("ai", () => ({
  generateObject: mocks.generateObject,
  generateText: vi.fn(),
  NoObjectGeneratedError: class extends Error {
    static isInstance() {
      return false;
    }
  },
}));
vi.mock("@/lib/ai/provider", () => ({
  createAiProvider: mocks.createAiProvider,
}));
vi.mock("@/lib/ai/settings", () => ({
  getModelCapabilities: mocks.getModelCapabilities,
}));

const BASE_URL = "https://llm.example.com/v1";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.FEATURE_AI_EXTRACTION = "on";
  mocks.createAiProvider.mockReturnValue({ provider: "mock" });
  mocks.getModelCapabilities.mockResolvedValue({
    text: true,
    image: true,
    file: false,
  });
});

describe("base URL reaches the provider", () => {
  // The chat route's base URL hand-off is covered in ai-chat-route.test.ts.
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
      undefined,
      { orgId: "o", feature: "extraction", keySource: "org" },
    );

    expect(mocks.getModelCapabilities).toHaveBeenCalledWith(
      "m",
      BASE_URL,
      expect.any(AbortSignal),
    );
    expect(mocks.createAiProvider).toHaveBeenCalledWith(
      "k",
      "m",
      BASE_URL,
      expect.objectContaining({ keySource: "org" }),
    );
  });

  it("import column matching", async () => {
    mocks.generateObject.mockResolvedValue({ object: { matches: [] } });

    const { getAiColumnMatches } = await import("@/lib/import/core/ai-match");
    await getAiColumnMatches({
      apiKey: "k",
      baseUrl: BASE_URL,
      model: "m",
      usage: { orgId: "o", feature: "import_match", keySource: "org" as const },
      entityKey: "invoices",
      fields: [{ name: "total", required: true }],
      unmappedHeaders: ["#"],
      samplesByHeader: { "#": ["1"] },
    });

    expect(mocks.createAiProvider).toHaveBeenCalledWith(
      "k",
      "m",
      BASE_URL,
      expect.objectContaining({ keySource: "org" }),
    );
  });

  it("stays on the default endpoint when no base URL is set", async () => {
    mocks.generateObject.mockResolvedValue({ object: { vendorName: "A" } });

    const { extractReceiptData } = await import("@/lib/expenses/ai-extraction");
    await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "k",
      "m",
      [],
      undefined,
      undefined,
      { orgId: "o", feature: "extraction", keySource: "org" },
    );

    expect(mocks.getModelCapabilities).toHaveBeenCalledWith(
      "m",
      undefined,
      expect.any(AbortSignal),
    );
    expect(mocks.createAiProvider).toHaveBeenCalledWith(
      "k",
      "m",
      undefined,
      expect.objectContaining({ keySource: "org" }),
    );
  });
});
