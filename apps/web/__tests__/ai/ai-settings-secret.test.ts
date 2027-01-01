import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { getRowMock } = vi.hoisted(() => ({
  getRowMock: vi.fn(),
}));

// A scope hands over a select chain that answers with the row.
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: unknown) => unknown) =>
    fn({
      select: () => ({
        from: () => ({ where: () => ({ limit: () => getRowMock() }) }),
      }),
    }),
}));

vi.mock("@/lib/ai/encryption", () => ({
  encryptApiKey: () => ({ encrypted: "x", iv: "y" }),
  decryptApiKey: () => "decrypted-db-key",
}));

import { getAiSettingsSecret } from "@/lib/ai/settings";

const ENVS = ["AI_API_KEY", "AI_MODEL_CHAT", "AI_MODEL_EXTRACTION"] as const;

describe("getAiSettingsSecret(orgId, feature)", () => {
  beforeEach(() => {
    for (const k of ENVS) delete process.env[k];
    getRowMock.mockReset();
  });

  afterEach(() => {
    for (const k of ENVS) delete process.env[k];
  });

  it("returns null when nothing is configured anywhere", async () => {
    getRowMock.mockResolvedValue([]);
    expect(await getAiSettingsSecret("org-1", "chat")).toBeNull();
    expect(await getAiSettingsSecret("org-1", "extraction")).toBeNull();
  });

  it("returns env apiKey + env model when both env vars are set (chat)", async () => {
    process.env.AI_API_KEY = "env-key";
    process.env.AI_MODEL_CHAT = "openai/gpt-4o-mini";
    expect(await getAiSettingsSecret("org-1", "chat")).toEqual({
      apiKey: "env-key",
      keySource: "deployment",
      model: "openai/gpt-4o-mini",
    });
    expect(getRowMock).not.toHaveBeenCalled();
  });

  it("returns env apiKey + env model for extraction independently", async () => {
    process.env.AI_API_KEY = "env-key";
    process.env.AI_MODEL_EXTRACTION = "openai/gpt-4o";
    expect(await getAiSettingsSecret("org-1", "extraction")).toEqual({
      apiKey: "env-key",
      keySource: "deployment",
      model: "openai/gpt-4o",
    });
  });

  it("falls through to DB per-feature model when only env apiKey is set", async () => {
    process.env.AI_API_KEY = "env-key";
    getRowMock.mockResolvedValue([
      {
        chatModel: "anthropic/claude-3-haiku",
        extractionModel: null,
        apiKeyEncrypted: null,
        apiKeyIv: null,
      },
    ]);
    expect(await getAiSettingsSecret("org-1", "chat")).toEqual({
      apiKey: "env-key",
      keySource: "deployment",
      model: "anthropic/claude-3-haiku",
    });
    expect(await getAiSettingsSecret("org-1", "extraction")).toBeNull();
  });

  it("returns DB apiKey + env model when only the model env is set", async () => {
    process.env.AI_MODEL_CHAT = "openai/gpt-4o-mini";
    getRowMock.mockResolvedValue([
      {
        chatModel: null,
        extractionModel: null,
        apiKeyEncrypted: "ciphertext",
        apiKeyIv: "iv",
      },
    ]);
    expect(await getAiSettingsSecret("org-1", "chat")).toEqual({
      apiKey: "decrypted-db-key",
      keySource: "org",
      model: "openai/gpt-4o-mini",
    });
  });

  it("returns DB apiKey + DB per-feature model when env unset", async () => {
    getRowMock.mockResolvedValue([
      {
        chatModel: "anthropic/claude-3-haiku",
        extractionModel: "openai/gpt-4o",
        apiKeyEncrypted: "ciphertext",
        apiKeyIv: "iv",
      },
    ]);
    expect(await getAiSettingsSecret("org-1", "chat")).toEqual({
      apiKey: "decrypted-db-key",
      keySource: "org",
      model: "anthropic/claude-3-haiku",
    });
    expect(await getAiSettingsSecret("org-1", "extraction")).toEqual({
      apiKey: "decrypted-db-key",
      keySource: "org",
      model: "openai/gpt-4o",
    });
  });

  it("returns null when DB row exists but the per-feature model is null and env is unset", async () => {
    getRowMock.mockResolvedValue([
      {
        chatModel: null,
        extractionModel: "openai/gpt-4o",
        apiKeyEncrypted: "ciphertext",
        apiKeyIv: "iv",
      },
    ]);
    expect(await getAiSettingsSecret("org-1", "chat")).toBeNull();
    expect(await getAiSettingsSecret("org-1", "extraction")).toEqual({
      apiKey: "decrypted-db-key",
      keySource: "org",
      model: "openai/gpt-4o",
    });
  });
});
