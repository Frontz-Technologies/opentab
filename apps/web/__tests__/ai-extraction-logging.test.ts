import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Uses the real logger: nothing the model read may reach any log output.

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
vi.mock("@/lib/ai/settings", () => ({
  getModelCapabilities: vi.fn(async () => ({
    text: true,
    image: true,
    file: true,
  })),
}));

const SENTINEL = "SENTINEL-INVOICE-4711-ACME";

describe("extractReceiptData logging", () => {
  let lines: string[];
  const spies: ReturnType<typeof vi.spyOn>[] = [];

  beforeEach(() => {
    process.env.FEATURE_AI_EXTRACTION = "on";
    generateObjectMock.mockReset();
    generateTextMock.mockReset();
    lines = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      spies.push(
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          lines.push(args.map(String).join(" "));
        }),
      );
    }
  });

  afterEach(() => {
    for (const s of spies.splice(0)) s.mockRestore();
  });

  async function run() {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    return extractReceiptData(
      Buffer.from("fake-pdf"),
      "application/pdf",
      "apiKey",
      "some/model",
    );
  }

  it("logs nothing of the raw answer or the error text when structured output fails", async () => {
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError(
        `No object generated: ${SENTINEL}`,
        `{"vendorName":"${SENTINEL}"`,
      ),
    );
    generateTextMock.mockResolvedValueOnce({
      text: JSON.stringify({ vendorName: "Acme", totalAmount: 10 }),
    });
    expect(await run()).not.toBeNull();
    expect(lines.some((l) => l.includes("structured output failed"))).toBe(
      true,
    );
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });

  it("logs nothing of an answer that is not valid JSON", async () => {
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("no object", "x"),
    );
    generateTextMock.mockResolvedValueOnce({
      text: `Sorry, here is ${SENTINEL} in prose`,
    });
    expect(await run()).toBeNull();
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });

  it("logs nothing of a provider error that echoes the document", async () => {
    generateObjectMock.mockRejectedValueOnce(new Error(`bad: ${SENTINEL}`));
    expect(await run()).toBeNull();
    expect(lines.some((l) => l.includes("extraction failed"))).toBe(true);
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });
});
