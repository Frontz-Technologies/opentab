import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { getRowMock } = vi.hoisted(() => ({
  getRowMock: vi.fn(),
}));

// The select chain answers with the row; a scope hands the same stand-in over.
const { db } = vi.hoisted(() => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: () => getRowMock() }) }),
    }),
  } as never,
}));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (tx: unknown) => unknown) => fn(db),
}));
vi.mock("@/lib/ai/encryption", () => ({
  encryptApiKey: () => ({ encrypted: "x", iv: "y" }),
  decryptApiKey: () => "decrypted",
}));

import { getAiSettings } from "@/lib/ai/settings";

const ENVS = ["AI_API_KEY", "AI_MODEL_CHAT", "AI_MODEL_EXTRACTION"] as const;

describe("getAiSettings — override flags from env", () => {
  beforeEach(() => {
    for (const k of ENVS) delete process.env[k];
    getRowMock.mockReset();
    getRowMock.mockResolvedValue([
      {
        enabled: true,
        chatModel: "anthropic/claude-3-haiku",
        extractionModel: "openai/gpt-4o",
        apiKeyEncrypted: "x",
        apiKeyIv: "y",
        apiKeyLast4: "1234",
        receiptExtractionEnabled: true,
      },
    ]);
  });

  afterEach(() => {
    for (const k of ENVS) delete process.env[k];
  });

  it("all override flags false when no env is set", async () => {
    const result = await getAiSettings("org-1", db);
    expect(result?.apiKeyOverriddenByEnv).toBe(false);
    expect(result?.chatModelOverriddenByEnv).toBe(false);
    expect(result?.extractionModelOverriddenByEnv).toBe(false);
  });

  it("apiKeyOverriddenByEnv true when AI_API_KEY is set", async () => {
    process.env.AI_API_KEY = "env-key";
    const result = await getAiSettings("org-1", db);
    expect(result?.apiKeyOverriddenByEnv).toBe(true);
  });

  it("chatModelOverriddenByEnv true when AI_MODEL_CHAT is set", async () => {
    process.env.AI_MODEL_CHAT = "openai/gpt-4o-mini";
    const result = await getAiSettings("org-1", db);
    expect(result?.chatModelOverriddenByEnv).toBe(true);
    expect(result?.extractionModelOverriddenByEnv).toBe(false);
  });

  it("extractionModelOverriddenByEnv true when AI_MODEL_EXTRACTION is set", async () => {
    process.env.AI_MODEL_EXTRACTION = "openai/gpt-4o";
    const result = await getAiSettings("org-1", db);
    expect(result?.extractionModelOverriddenByEnv).toBe(true);
    expect(result?.chatModelOverriddenByEnv).toBe(false);
  });

  it("returned shape includes chatModel + extractionModel + override flags", async () => {
    const result = await getAiSettings("org-1", db);
    expect(result).toMatchObject({
      enabled: true,
      chatModel: "anthropic/claude-3-haiku",
      extractionModel: "openai/gpt-4o",
      apiKeyLast4: "1234",
      hasApiKey: true,
      receiptExtractionEnabled: true,
      apiKeyOverriddenByEnv: false,
      chatModelOverriddenByEnv: false,
      extractionModelOverriddenByEnv: false,
    });
  });

  it("returns null when there is no DB row (env-only deployment posture)", async () => {
    // page.tsx synthesises override flags + empty data when getAiSettings
    // returns null; the function itself returning null is the contract.
    getRowMock.mockResolvedValue([]);
    process.env.AI_API_KEY = "env-key";
    process.env.AI_MODEL_CHAT = "openai/gpt-4o-mini";
    expect(await getAiSettings("org-1", db)).toBeNull();
  });
});
