import { beforeEach, describe, expect, it, vi } from "vitest";

const ai = vi.hoisted(() => ({
  getAiSettings: vi.fn(),
  getEnvAiApiKey: vi.fn(),
  getEnvAiBaseUrl: vi.fn(),
  isFeatureEnabled: vi.fn(),
}));
vi.mock("@/lib/ai", () => ai);

import { getMailboxAiState } from "@/app/(app)/settings/integrations/mailbox/ai-state";

const settings = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  receiptExtractionEnabled: true,
  hasApiKey: true,
  baseUrl: "https://api.example.test/v1",
  ...over,
});

describe("getMailboxAiState", () => {
  beforeEach(() => {
    ai.getAiSettings.mockResolvedValue(settings());
    ai.getEnvAiApiKey.mockReturnValue(undefined);
    ai.getEnvAiBaseUrl.mockReturnValue(undefined);
    ai.isFeatureEnabled.mockReturnValue(true);
  });

  it("is on with the provider host when the org set up AI", async () => {
    expect(await getMailboxAiState("o")).toEqual({
      on: true,
      provider: "api.example.test",
    });
  });

  it("is off when the org switched AI or receipt reading off, even with a deployment key", async () => {
    ai.getEnvAiApiKey.mockReturnValue("key");
    ai.getAiSettings.mockResolvedValue(settings({ enabled: false }));
    expect((await getMailboxAiState("o")).on).toBe(false);
    ai.getAiSettings.mockResolvedValue(
      settings({ receiptExtractionEnabled: false }),
    );
    expect((await getMailboxAiState("o")).on).toBe(false);
  });

  it("is off with no key, and when the feature is off", async () => {
    ai.getAiSettings.mockResolvedValue(settings({ hasApiKey: false }));
    expect((await getMailboxAiState("o")).on).toBe(false);
    ai.getAiSettings.mockResolvedValue(settings());
    ai.isFeatureEnabled.mockReturnValue(false);
    expect((await getMailboxAiState("o")).on).toBe(false);
  });

  it("ignores the stored URL when the deployment fixes the endpoint", async () => {
    ai.getEnvAiApiKey.mockReturnValue("key");
    expect(await getMailboxAiState("o")).toEqual({ on: true, provider: null });
    ai.getEnvAiBaseUrl.mockReturnValue("https://gateway.example.test/v1");
    expect((await getMailboxAiState("o")).provider).toBe(
      "gateway.example.test",
    );
  });

  it("is on with a deployment key and no org settings", async () => {
    ai.getAiSettings.mockResolvedValue(null);
    ai.getEnvAiApiKey.mockReturnValue("key");
    expect((await getMailboxAiState("o")).on).toBe(true);
  });
});
