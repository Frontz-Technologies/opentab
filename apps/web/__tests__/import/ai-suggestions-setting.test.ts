import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getAiSettings: vi.fn(),
  getAiSettingsSecret: vi.fn(),
  getAiColumnMatches: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({ recordActivity: vi.fn() }));
vi.mock("@/lib/ai/settings", () => ({
  getAiSettings: mocks.getAiSettings,
  getAiSettingsSecret: mocks.getAiSettingsSecret,
}));
vi.mock("@/lib/import/core/ai-match", () => ({
  getAiColumnMatches: mocks.getAiColumnMatches,
}));

import { getAiSuggestions } from "../../app/(app)/import/[entity]/actions";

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
    expect(mocks.getAiSettings).toHaveBeenCalledWith("o");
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

  it("passes the provider at most 3 samples of 32 characters per column", async () => {
    await getAiSuggestions("contacts", {
      unmappedHeaders: ["x"],
      samplesByHeader: {
        x: ["a".repeat(100), "b", "c", "d", "e"],
        other: ["not asked for"],
      },
    });
    const sent = mocks.getAiColumnMatches.mock.calls[0][0].samplesByHeader;
    expect(sent).toEqual({ x: ["a".repeat(32), "b", "c"] });
  });
});
