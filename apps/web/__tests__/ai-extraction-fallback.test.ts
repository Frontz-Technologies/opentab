import { describe, it, expect, vi, beforeEach } from "vitest";

const extractionUsage = {
  orgId: "o",
  feature: "extraction",
  keySource: "org",
} as const;
const generateObjectMock = vi.fn();
const generateTextMock = vi.fn();

class FakeNoObjectGeneratedError extends Error {
  text?: string;
  constructor(message: string, text?: string) {
    super(message);
    this.name = "AI_NoObjectGeneratedError";
    this.text = text;
  }
  static isInstance(e: unknown): e is FakeNoObjectGeneratedError {
    return e instanceof FakeNoObjectGeneratedError;
  }
}

vi.mock("ai", () => ({
  generateObject: (...args: unknown[]) => generateObjectMock(...args),
  generateText: (...args: unknown[]) => generateTextMock(...args),
  NoObjectGeneratedError: FakeNoObjectGeneratedError,
}));

vi.mock("@/lib/ai/provider", () => ({
  createAiProvider: vi.fn(() => ({ provider: "mock" })),
}));

vi.mock("@/lib/ai/model-capabilities", () => ({
  modelCapabilities: vi.fn(async () => ({
    tools: "yes",
    image: "yes",
    file: "yes",
  })),
}));

const warnSpy = vi.fn();
const infoSpy = vi.fn();
vi.mock("@/lib/logging/logger", () => ({
  createLogger: () => ({
    info: (...args: unknown[]) => infoSpy(...args),
    warn: (...args: unknown[]) => warnSpy(...args),
    error: vi.fn(),
    debug: vi.fn(),
    time: () => () => {},
  }),
}));

describe("extractReceiptData — NoObjectGeneratedError observability", () => {
  beforeEach(() => {
    process.env.FEATURE_AI_EXTRACTION = "on";
    generateObjectMock.mockReset();
    generateTextMock.mockReset();
    warnSpy.mockReset();
    infoSpy.mockReset();
  });

  it("falls back to text parsing and logs no model answer on NoObjectGeneratedError", async () => {
    const rawText = "x".repeat(2048);
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError(
        "No object generated: could not parse the response",
        rawText,
      ),
    );
    generateTextMock.mockResolvedValueOnce({
      text: JSON.stringify({ vendorName: "Acme", totalAmount: 10 }),
    });

    process.env.AI_MODEL_EXTRACTION = "google/gemini-2.5-flash-lite";
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    await extractReceiptData(
      Buffer.from("fake-pdf"),
      "application/pdf",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      [{ code: "gr_other", name: "Other" }],
      undefined,
      undefined,
      { orgId: "o", feature: "extraction", keySource: "org" },
    );

    const warnCall = warnSpy.mock.calls.find(
      ([message]) =>
        typeof message === "string" &&
        message.startsWith("structured output failed"),
    );
    expect(warnCall).toBeDefined();
    const meta = warnCall?.[1] as Record<string, unknown>;
    expect(meta).not.toHaveProperty("rawResponse");
    expect(meta).not.toHaveProperty("error");
    expect(meta.errorName).toBe("AI_NoObjectGeneratedError");
  });

  it("leaves room for a reasoning model's thinking in the output limit of both calls", async () => {
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("no object", "not json"),
    );
    generateTextMock.mockResolvedValueOnce({
      text: JSON.stringify({ vendorName: "Acme", totalAmount: 10 }),
    });
    process.env.AI_MODEL_EXTRACTION = "m";
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");

    await extractReceiptData(
      Buffer.from("fake-pdf"),
      "application/pdf",
      "apiKey",
      "m",
      [{ code: "gr_other", name: "Other" }],
      undefined,
      undefined,
      { orgId: "o", feature: "extraction", keySource: "org" },
    );

    expect(
      generateObjectMock.mock.calls[0][0].maxOutputTokens,
    ).toBeGreaterThanOrEqual(8000);
    expect(
      generateTextMock.mock.calls[0][0].maxOutputTokens,
    ).toBeGreaterThanOrEqual(8000);
  });

  it("logs the generated JSON Schema at most once per category-code set per process", async () => {
    generateObjectMock.mockResolvedValue({ object: { vendorName: "A" } });

    process.env.AI_MODEL_EXTRACTION = "google/gemini-2.5-flash-lite";
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    const categories = [{ code: "gr_rent", name: "Rent" }];
    await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      categories,
      undefined,
      undefined,
      { orgId: "o", feature: "extraction", keySource: "org" },
    );
    await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      categories,
      undefined,
      undefined,
      { orgId: "o", feature: "extraction", keySource: "org" },
    );

    const schemaDumpCalls = infoSpy.mock.calls.filter(
      ([message]) =>
        typeof message === "string" && message === "extraction JSON schema",
    );
    expect(schemaDumpCalls).toHaveLength(1);
    const meta = schemaDumpCalls[0]?.[1] as Record<string, unknown>;
    expect(meta.jsonSchema).toBeDefined();
    expect(meta.categoryCount).toBe(1);
  });

  it.each(["AiBudgetExceededError", "AiConfigError"] as const)(
    "rethrows %s instead of returning null",
    async (name) => {
      const limits = await import("@/lib/ai-usage");
      const error = new limits[name]();
      generateObjectMock.mockRejectedValueOnce(error);
      process.env.AI_MODEL_EXTRACTION = "google/gemini-2.5-flash-lite";
      const { extractReceiptData } =
        await import("../lib/expenses/ai-extraction");
      await expect(
        extractReceiptData(
          Buffer.from("x"),
          "image/png",
          "apiKey",
          "google/gemini-2.5-flash-lite",
          [],
          undefined,
          undefined,
          extractionUsage,
        ),
      ).rejects.toBe(error);
      expect(generateTextMock).not.toHaveBeenCalled();
    },
  );

  it("rethrows a budget error raised by the text fallback", async () => {
    const limits = await import("@/lib/ai-usage");
    const error = new limits.AiBudgetExceededError();
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("bad", "not json"),
    );
    generateTextMock.mockRejectedValueOnce(error);
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    await expect(
      extractReceiptData(
        Buffer.from("x"),
        "image/png",
        "apiKey",
        "google/gemini-2.5-flash-lite",
        [],
        undefined,
        undefined,
        extractionUsage,
      ),
    ).rejects.toBe(error);
  });

  it("text fallback accepts numbers", async () => {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("bad", "t"),
    );
    generateTextMock.mockResolvedValue({
      text: '```json\n{"vendorName":"Acme","totalAmount":12.5,"netAmount":10.08,"vatAmount":2.42,"categoryCode":"hallucinated","lineItems":[{"name":"Tea","quantity":2,"unitPrice":3.25,"taxRate":24}]}\n```',
    });

    const result = await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      [{ code: "gr_rent", name: "Rent" }],
      undefined,
      undefined,
      extractionUsage,
    );

    expect(result).toMatchObject({
      vendorName: "Acme",
      totalAmount: "12.5",
      netAmount: "10.08",
      vatAmount: "2.42",
      categoryCode: null,
      lineItems: [
        { name: "Tea", quantity: "2", unitPrice: "3.25", taxRate: "24" },
      ],
    });
  });

  it("bounds the whole call with one deadline and one retry", async () => {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("bad", "t"),
    );
    generateTextMock.mockResolvedValue({ text: "{}" });

    await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      [{ code: "gr_rent", name: "Rent" }],
      undefined,
      undefined,
      extractionUsage,
    );

    const objectCall = generateObjectMock.mock.calls[0]![0];
    const textCall = generateTextMock.mock.calls[0]![0];
    expect(objectCall.maxRetries).toBe(1);
    expect(textCall.maxRetries).toBe(1);
    expect(objectCall.abortSignal).toBeInstanceOf(AbortSignal);
    expect(textCall.abortSignal).toBe(objectCall.abortSignal);
  });

  it("returns null without a text retry when the provider refuses", async () => {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    generateObjectMock.mockRejectedValue(
      new Error("Schema is too complex for compilation."),
    );

    const result = await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      [{ code: "gr_rent", name: "Rent" }],
      undefined,
      undefined,
      extractionUsage,
    );

    expect(result).toBeNull();
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it.each([
    ["an array", '[{"vendorName":"A"}]'],
    ["null", "null"],
    ["a nested object in a scalar field", '{"vendorName":{"a":1}}'],
    ["a non-array lineItems", '{"lineItems":"none"}'],
  ])("returns null when the text answer is %s", async (_label, text) => {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("bad", "t"),
    );
    generateTextMock.mockResolvedValue({ text });

    const result = await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      [{ code: "gr_rent", name: "Rent" }],
      undefined,
      undefined,
      extractionUsage,
    );

    expect(result).toBeNull();
  });

  it("accepts a text answer with missing fields", async () => {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("bad", "t"),
    );
    generateTextMock.mockResolvedValue({ text: '{"totalAmount":5}' });

    const result = await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      [],
      undefined,
      undefined,
      extractionUsage,
    );

    expect(result).toMatchObject({ totalAmount: "5", lineItems: [] });
  });

  it("reads the structured call's own text before a second call", async () => {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("bad", '{"totalAmount":12.5}'),
    );

    const result = await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "apiKey",
      "google/gemini-2.5-flash-lite",
      [],
      undefined,
      undefined,
      extractionUsage,
    );

    expect(result).toMatchObject({ totalAmount: "12.5" });
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("puts the capability lookup under the same deadline", async () => {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    const { modelCapabilities } = await import("@/lib/ai/model-capabilities");
    generateObjectMock.mockResolvedValue({ object: {} });
    await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "k",
      "m",
      [],
      undefined,
      undefined,
      extractionUsage,
    );

    const signal = vi.mocked(modelCapabilities).mock.calls.at(-1)![2];
    expect(signal).toBe(generateObjectMock.mock.calls[0]![0].abortSignal);
  });

  it("gives a custom endpoint the longer limit its requests already have", async () => {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    generateObjectMock.mockResolvedValue({ object: {} });

    await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "k",
      "m",
      [],
      undefined,
      undefined,
      extractionUsage,
    );
    await extractReceiptData(
      Buffer.from("x"),
      "image/png",
      "k",
      "m",
      [],
      "http://llm.local/v1",
      undefined,
      extractionUsage,
    );

    expect(timeoutSpy.mock.calls.map(([ms]) => ms)).toEqual([45_000, 180_000]);
    timeoutSpy.mockRestore();
  });
});
