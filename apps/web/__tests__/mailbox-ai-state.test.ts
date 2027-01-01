import { beforeEach, describe, expect, it, vi } from "vitest";

const ai = vi.hoisted(() => ({
  getAiSettings: vi.fn(),
  getAiSettingsSecret: vi.fn(),
  isFeatureEnabled: vi.fn(),
}));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: unknown) => unknown) => fn({}),
}));
vi.mock("@/lib/ai", () => ai);

import { getMailboxAiState } from "@/app/(app)/settings/integrations/mailbox/ai-state";

const settings = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  receiptExtractionEnabled: true,
  ...over,
});

describe("getMailboxAiState", () => {
  beforeEach(() => {
    ai.getAiSettings.mockResolvedValue(settings());
    ai.getAiSettingsSecret.mockResolvedValue({
      apiKey: "k",
      model: "m",
      baseUrl: "https://api.example.test/v1",
    });
    ai.isFeatureEnabled.mockReturnValue(true);
  });

  it("is on with the provider host the job will call", async () => {
    expect(await getMailboxAiState("o")).toEqual({
      on: true,
      provider: "api.example.test",
    });
    expect(ai.getAiSettingsSecret).toHaveBeenCalledWith("o", "extraction");
  });

  it("names OpenRouter when the key has no endpoint of its own (the default and the OpenRouter preset)", async () => {
    ai.getAiSettingsSecret.mockResolvedValue({ apiKey: "k", model: "m" });
    expect(await getMailboxAiState("o")).toEqual({
      on: true,
      provider: "openrouter.ai",
    });
  });

  it("is off when the org switched AI or receipt reading off, even with a deployment key", async () => {
    ai.getAiSettings.mockResolvedValue(settings({ enabled: false }));
    expect((await getMailboxAiState("o")).on).toBe(false);
    ai.getAiSettings.mockResolvedValue(
      settings({ receiptExtractionEnabled: false }),
    );
    expect(await getMailboxAiState("o")).toEqual({ on: false, provider: null });
  });

  it("is off when the feature is off", async () => {
    ai.isFeatureEnabled.mockReturnValue(false);
    expect((await getMailboxAiState("o")).on).toBe(false);
  });

  it("is off when the job would send nothing: no key, or no extraction model", async () => {
    ai.getAiSettingsSecret.mockResolvedValue(null);
    expect(await getMailboxAiState("o")).toEqual({ on: false, provider: null });
  });

  it("is off, and does not throw, when the stored key cannot be decrypted", async () => {
    ai.getAiSettingsSecret.mockRejectedValue(new Error("bad decrypt"));
    expect(await getMailboxAiState("o")).toEqual({ on: false, provider: null });
  });

  it("is on with a key and no org settings", async () => {
    ai.getAiSettings.mockResolvedValue(null);
    expect((await getMailboxAiState("o")).on).toBe(true);
  });
});
