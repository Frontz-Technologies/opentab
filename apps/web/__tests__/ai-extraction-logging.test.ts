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
vi.mock("@/lib/ai/model-capabilities", () => ({
  modelCapabilities: vi.fn(async () => ({
    tools: "yes",
    image: "yes",
    file: "yes",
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
      [],
      undefined,
      undefined,
      { orgId: "o", feature: "extraction", keySource: "org" },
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
    // The answer starts with the sentinel: JSON.parse quotes the start of the
    // text in its error message. A short prefix is enough to prove a leak.
    generateTextMock.mockResolvedValueOnce({
      text: `${SENTINEL} in prose, not JSON`,
    });
    expect(await run()).toBeNull();
    expect(lines.some((l) => l.includes("extraction failed"))).toBe(true);
    expect(lines.join("\n")).not.toContain("SENTINEL");
  });

  async function runWith(beforeSend: () => Promise<boolean>) {
    const { extractReceiptData } =
      await import("../lib/expenses/ai-extraction");
    return extractReceiptData(
      Buffer.from("fake-pdf"),
      "application/pdf",
      "apiKey",
      "some/model",
      [],
      undefined,
      beforeSend,
      { orgId: "o", feature: "extraction", keySource: "org" },
    );
  }

  it("sends nothing when the check says no, and does not log it as a failure", async () => {
    const { ExtractionDeclined } =
      await import("../lib/expenses/ai-extraction");
    await expect(runWith(async () => false)).rejects.toBeInstanceOf(
      ExtractionDeclined,
    );
    expect(generateObjectMock).not.toHaveBeenCalled();
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(lines.some((l) => l.includes("extraction failed"))).toBe(false);
  });

  it("checks again before the text fallback sends the file a second time", async () => {
    const { ExtractionDeclined } =
      await import("../lib/expenses/ai-extraction");
    generateObjectMock.mockRejectedValueOnce(
      new FakeNoObjectGeneratedError("no object", "x"),
    );
    const checks = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(runWith(checks)).rejects.toBeInstanceOf(ExtractionDeclined);
    expect(checks).toHaveBeenCalledTimes(2);
    expect(generateObjectMock).toHaveBeenCalledTimes(1);
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("logs nothing of a provider error that echoes the document", async () => {
    generateObjectMock.mockRejectedValueOnce(new Error(`bad: ${SENTINEL}`));
    expect(await run()).toBeNull();
    expect(lines.some((l) => l.includes("extraction failed"))).toBe(true);
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });
});
