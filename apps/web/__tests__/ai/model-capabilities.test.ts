import { afterEach, describe, expect, it, vi } from "vitest";
import { modelCapabilities } from "@/lib/ai/model-capabilities";
import { getExtractionStrategy } from "@/lib/expenses/ai-extraction";

const UNKNOWN = { tools: "unknown", image: "unknown", file: "unknown" };

afterEach(() => vi.unstubAllGlobals());

describe("modelCapabilities", () => {
  it.each([
    ["https://api.anthropic.com/v1", "claude-haiku-5-5", "yes", "yes"],
    ["https://api.openai.com/v1", "gpt-4o", "yes", "yes"],
    [
      "https://generativelanguage.googleapis.com/v1beta",
      "gemini-2.5-flash",
      "yes",
      "yes",
    ],
  ])("reads the maker's catalogue for %s", async (url, model, tools, image) => {
    const caps = await modelCapabilities(model, url);
    expect(caps).toEqual({ tools, image, file: "unknown" });
  });

  it.each([
    "https://api.anthropic.com/v1",
    "https://api.openai.com/v1",
    "https://generativelanguage.googleapis.com/v1beta",
  ])(
    "says unknown, never no, for a model the catalogue lacks (%s)",
    async (url) => {
      expect(await modelCapabilities("brand-new-model-9", url)).toEqual(
        UNKNOWN,
      );
    },
  );

  it("says unknown for a compatible endpoint, whatever the model", async () => {
    expect(await modelCapabilities("m", "https://llm.example.com/v1")).toEqual(
      UNKNOWN,
    );
  });

  it("reads OpenRouter's list for tools, image and file", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        Response.json({
          data: [
            {
              id: "a/full",
              architecture: { input_modalities: ["text", "image", "file"] },
              supported_parameters: ["tools", "temperature"],
            },
            {
              id: "a/plain",
              architecture: { input_modalities: ["text"] },
              supported_parameters: ["temperature"],
            },
          ],
        }),
      ),
    );
    expect(await modelCapabilities("a/full", null)).toEqual({
      tools: "yes",
      image: "yes",
      file: "yes",
    });
    expect(await modelCapabilities("a/plain", null)).toEqual({
      tools: "no",
      image: "no",
      file: "no",
    });
    expect(await modelCapabilities("a/missing", null)).toEqual(UNKNOWN);
  });

  it("says unknown when OpenRouter's list cannot be read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect(await modelCapabilities("a/full", null)).toEqual(UNKNOWN);
  });
});

describe("getExtractionStrategy with flags", () => {
  const caps = (image: string, file: string) =>
    ({ tools: "unknown", image, file }) as never;

  it("tries pictures when image is unknown", () => {
    expect(getExtractionStrategy("image/png", caps("unknown", "unknown"))).toBe(
      "image",
    );
    expect(
      getExtractionStrategy("application/pdf", caps("unknown", "unknown")),
    ).toBe("image");
  });

  it("sends a PDF as a file only when file is yes, and refuses a no image", () => {
    expect(getExtractionStrategy("application/pdf", caps("yes", "yes"))).toBe(
      "file",
    );
    expect(getExtractionStrategy("image/png", caps("no", "no"))).toBeNull();
  });
});

describe("modelCapabilities with a conditional or missing flag", () => {
  it.each([
    ["a conditional value", { usage: "conditional" }, { image: true }],
    ["a missing tools block", undefined, { image: "conditional" }],
    ["an empty capabilities block", undefined, undefined],
  ])("keeps %s unknown, never yes or no", async (_n, tools, inputs) => {
    vi.resetModules();
    vi.doMock("@/lib/ai/provider", () => ({
      catalogueEntry: () => ({
        endpoints: {
          main: { operation: "language", capabilities: { tools, inputs } },
        },
      }),
    }));
    const { modelCapabilities: caps } =
      await import("@/lib/ai/model-capabilities");
    const result = await caps("m", "https://api.anthropic.com/v1");
    expect(result.tools).toBe("unknown");
    expect(result.file).toBe("unknown");
    expect(result.image).toBe(
      inputs && (inputs as { image: unknown }).image === true
        ? "yes"
        : "unknown",
    );
    vi.doUnmock("@/lib/ai/provider");
  });
});
