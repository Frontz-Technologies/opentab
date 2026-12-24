import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Use-time resolution of the API key and base URL (AC-1, AC-4, AC-5, AC-7)
// and the capability fallback for custom endpoints (AC-8).

const { getRowMock, assertPublicAddressMock } = vi.hoisted(() => ({
  getRowMock: vi.fn(),
  assertPublicAddressMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: () => getRowMock() }) }),
    }),
  },
}));
vi.mock("@/lib/ai/encryption", () => ({
  encryptApiKey: () => ({ encrypted: "x", iv: "y", last4: "1234" }),
  decryptApiKey: () => "decrypted-db-key",
}));
vi.mock("@/lib/net-safety", () => ({
  assertPublicAddress: assertPublicAddressMock,
  UnsafeAddressError: class UnsafeAddressError extends Error {},
}));

import {
  getAiSettings,
  getAiSettingsSecret,
  getModelCapabilities,
} from "@/lib/ai/settings";
import { getExtractionStrategy } from "@/lib/expenses/ai-extraction";

const ENVS = [
  "AI_API_KEY",
  "OPENROUTER_API_KEY",
  "AI_BASE_URL",
  "AI_ALLOW_PRIVATE_BASE_URL",
  "AI_MODEL_CHAT",
  "AI_MODEL_EXTRACTION",
] as const;

function row(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    chatModel: "m-chat",
    extractionModel: "m-extract",
    apiKeyEncrypted: "ciphertext",
    apiKeyIv: "iv",
    apiKeyLast4: "1234",
    baseUrl: null,
    receiptExtractionEnabled: true,
    ...overrides,
  };
}

beforeEach(() => {
  for (const k of ENVS) delete process.env[k];
  getRowMock.mockReset();
  assertPublicAddressMock.mockReset();
  assertPublicAddressMock.mockResolvedValue({ address: "93.184.216.34" });
});

afterEach(() => {
  for (const k of ENVS) delete process.env[k];
});

describe("getAiSettingsSecret base URL", () => {
  it("omits baseUrl when none is configured", async () => {
    getRowMock.mockResolvedValue([row()]);
    expect(await getAiSettingsSecret("org-1", "chat")).toEqual({
      apiKey: "decrypted-db-key",
      keySource: "org",
      model: "m-chat",
    });
    expect(assertPublicAddressMock).not.toHaveBeenCalled();
  });

  it("looks the stored base URL up under the organisation's key", async () => {
    getRowMock.mockResolvedValue([
      row({ baseUrl: "https://llm.example.com/v1" }),
    ]);
    await getAiSettingsSecret("org-1", "chat");
    expect(assertPublicAddressMock).toHaveBeenCalledWith(
      "llm.example.com",
      expect.objectContaining({ lookupKey: "org-1" }),
    );
  });

  it("uses the org base URL, normalised, with the org key", async () => {
    getRowMock.mockResolvedValue([
      row({ baseUrl: "https://llm.example.com/v1/" }),
    ]);
    expect(await getAiSettingsSecret("org-1", "chat")).toEqual({
      apiKey: "decrypted-db-key",
      keySource: "org",
      model: "m-chat",
      baseUrl: "https://llm.example.com/v1",
    });
  });

  it("AI_BASE_URL beats the org value", async () => {
    process.env.AI_BASE_URL = "https://env.example.com/v1";
    getRowMock.mockResolvedValue([
      row({ baseUrl: "https://llm.example.com/v1" }),
    ]);
    const secret = await getAiSettingsSecret("org-1", "chat");
    expect(secret?.baseUrl).toBe("https://env.example.com/v1");
  });

  it("never sends a deployment key to an org-chosen base URL", async () => {
    process.env.AI_API_KEY = "env-key";
    process.env.AI_MODEL_CHAT = "env-model";
    getRowMock.mockResolvedValue([
      row({ baseUrl: "https://attacker.example.com/v1" }),
    ]);
    expect(await getAiSettingsSecret("org-1", "chat")).toEqual({
      apiKey: "env-key",
      keySource: "deployment",
      model: "env-model",
    });
  });

  it("returns null and checks again at use time when the URL is now private", async () => {
    const { UnsafeAddressError } = await import("@/lib/net-safety");
    assertPublicAddressMock.mockRejectedValue(new UnsafeAddressError("no"));
    getRowMock.mockResolvedValue([
      row({ baseUrl: "https://rebinds.example.com/v1" }),
    ]);
    expect(await getAiSettingsSecret("org-1", "chat")).toBeNull();
  });

  it("returns null for a stored http URL unless the deployment opts in", async () => {
    getRowMock.mockResolvedValue([
      row({ baseUrl: "http://10.0.0.5:11434/v1" }),
    ]);
    expect(await getAiSettingsSecret("org-1", "chat")).toBeNull();

    process.env.AI_ALLOW_PRIVATE_BASE_URL = "true";
    expect(await getAiSettingsSecret("org-1", "chat")).toEqual({
      apiKey: "decrypted-db-key",
      keySource: "org",
      model: "m-chat",
      baseUrl: "http://10.0.0.5:11434/v1",
    });
  });
});

describe("env API key names", () => {
  it("AI_API_KEY works", async () => {
    process.env.AI_API_KEY = "new-key";
    process.env.AI_MODEL_CHAT = "m";
    expect((await getAiSettingsSecret("org-1", "chat"))?.apiKey).toBe(
      "new-key",
    );
  });

  it("OPENROUTER_API_KEY still works", async () => {
    process.env.OPENROUTER_API_KEY = "old-key";
    process.env.AI_MODEL_CHAT = "m";
    expect((await getAiSettingsSecret("org-1", "chat"))?.apiKey).toBe(
      "old-key",
    );
  });

  it("AI_API_KEY wins when both are set", async () => {
    process.env.AI_API_KEY = "new-key";
    process.env.OPENROUTER_API_KEY = "old-key";
    process.env.AI_MODEL_CHAT = "m";
    expect((await getAiSettingsSecret("org-1", "chat"))?.apiKey).toBe(
      "new-key",
    );
  });
});

describe("getAiSettings base URL flags", () => {
  it("exposes the stored URL and no override by default", async () => {
    getRowMock.mockResolvedValue([
      row({ baseUrl: "https://llm.example.com/v1" }),
    ]);
    expect(await getAiSettings("org-1")).toMatchObject({
      baseUrl: "https://llm.example.com/v1",
      baseUrlOverriddenByEnv: false,
    });
  });

  it("flags the base URL as set by deployment for AI_BASE_URL", async () => {
    process.env.AI_BASE_URL = "https://env.example.com/v1";
    getRowMock.mockResolvedValue([row()]);
    expect((await getAiSettings("org-1"))?.baseUrlOverriddenByEnv).toBe(true);
  });

  it("flags it for a deployment key too, and AI_API_KEY counts as the key override", async () => {
    process.env.AI_API_KEY = "k";
    getRowMock.mockResolvedValue([row()]);
    const result = await getAiSettings("org-1");
    expect(result?.baseUrlOverriddenByEnv).toBe(true);
    expect(result?.apiKeyOverriddenByEnv).toBe(true);
  });
});

describe("custom endpoint capabilities", () => {
  it("assumes text and image without calling the OpenRouter list", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const caps = await getModelCapabilities("m", "https://llm.example.com/v1");
    expect(caps).toEqual({ text: true, image: true, file: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("lets receipts through as PDF and image on a custom endpoint", async () => {
    const caps = await getModelCapabilities("m", "https://llm.example.com/v1");
    expect(getExtractionStrategy("application/pdf", caps)).not.toBeNull();
    expect(getExtractionStrategy("image/png", caps)).not.toBeNull();
  });
});
