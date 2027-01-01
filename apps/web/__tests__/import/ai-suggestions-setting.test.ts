import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getAiSettings: vi.fn(),
  getAiSettingsSecret: vi.fn(),
  getAiColumnMatches: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => `import.${key}`,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: unknown) => unknown) => fn({}),
}));
vi.mock("@/lib/ai/settings", () => ({
  getAiSettings: mocks.getAiSettings,
  getAiSettingsSecret: mocks.getAiSettingsSecret,
}));
vi.mock("@/lib/import/core/ai-match", () => ({
  getAiColumnMatches: mocks.getAiColumnMatches,
}));

import { AiBudgetExceededError, AiConfigError } from "@/lib/ai-usage";
import { getAiSuggestions } from "../../app/(app)/import/[entity]/temp-file-actions";

const input = { unmappedHeaders: ["x"], samplesByHeader: { x: ["1"] } };

describe("getAiSuggestions follows the organisation's AI setting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({
      org: { id: "o" },
      user: { id: "u" },
      role: "owner",
    });
    mocks.getAiSettings.mockResolvedValue({ enabled: true });
    mocks.getAiSettingsSecret.mockResolvedValue({ apiKey: "k", model: "m" });
    mocks.getAiColumnMatches.mockResolvedValue([
      { ourField: "name", theirHeader: "x", confidence: 0.9, autoApply: true },
    ]);
  });

  it("returns nothing and calls no provider when the setting is off", async () => {
    mocks.getAiSettings.mockResolvedValue({ enabled: false });
    expect(await getAiSuggestions("contacts", input)).toEqual([]);
    expect(mocks.getAiSettings).toHaveBeenCalledWith("o", {});
    expect(mocks.getAiSettingsSecret).not.toHaveBeenCalled();
    expect(mocks.getAiColumnMatches).not.toHaveBeenCalled();
  });

  it("suggests columns when the setting is on", async () => {
    expect(await getAiSuggestions("contacts", input)).toHaveLength(1);
    expect(mocks.getAiColumnMatches).toHaveBeenCalledTimes(1);
  });

  it("suggests columns from a deployment key when the organisation has no settings row", async () => {
    mocks.getAiSettings.mockResolvedValue(null);
    expect(await getAiSuggestions("contacts", input)).toHaveLength(1);
  });

  it.each([
    [
      "headers that are not a list",
      { unmappedHeaders: "x", samplesByHeader: {} },
    ],
    [
      "samples that are not lists",
      { unmappedHeaders: ["x"], samplesByHeader: { x: "1" } },
    ],
    ["no samples object", { unmappedHeaders: ["x"] }],
    [
      "too many samples",
      { unmappedHeaders: ["x"], samplesByHeader: { x: ["1", "2", "3", "4"] } },
    ],
    [
      "a sample that is too long",
      { unmappedHeaders: ["x"], samplesByHeader: { x: ["a".repeat(33)] } },
    ],
    [
      "too many headers",
      { unmappedHeaders: Array(1001).fill("x"), samplesByHeader: {} },
    ],
    [
      "a header over 500 characters",
      { unmappedHeaders: ["h".repeat(501)], samplesByHeader: {} },
    ],
    [
      "a sample key over 500 characters",
      { unmappedHeaders: ["x"], samplesByHeader: { ["k".repeat(501)]: ["1"] } },
    ],
    [
      "too many sample keys",
      {
        unmappedHeaders: ["x"],
        samplesByHeader: Object.fromEntries(
          Array.from({ length: 1001 }, (_, i) => [`h${i}`, ["1"]]),
        ),
      },
    ],
  ])(
    "rejects %s with a translated error and calls no provider",
    async (_n, bad) => {
      await expect(getAiSuggestions("contacts", bad as never)).rejects.toThrow(
        "import.errorInvalidAiInput",
      );
      expect(mocks.getAiColumnMatches).not.toHaveBeenCalled();
    },
  );

  it.each(["nope", "constructor", "__proto__", ""])(
    "rejects the unknown import type %j with the same translated error",
    async (key) => {
      await expect(getAiSuggestions(key, input)).rejects.toThrow(
        "import.errorInvalidAiInput",
      );
      expect(mocks.getAiColumnMatches).not.toHaveBeenCalled();
    },
  );

  it("passes valid input to the provider as given", async () => {
    await getAiSuggestions("contacts", input);
    expect(mocks.getAiColumnMatches.mock.calls[0][0]).toMatchObject({
      unmappedHeaders: ["x"],
      samplesByHeader: { x: ["1"] },
    });
  });

  it("returns the budget code when the budget is used up", async () => {
    mocks.getAiColumnMatches.mockRejectedValue(new AiBudgetExceededError());
    expect(await getAiSuggestions("contacts", input)).toEqual({
      error: "ai_budget_exceeded",
    });
  });

  it("returns the config code when a model has no price", async () => {
    mocks.getAiColumnMatches.mockRejectedValue(new AiConfigError());
    expect(await getAiSuggestions("contacts", input)).toEqual({
      error: "ai_config",
    });
  });
});
