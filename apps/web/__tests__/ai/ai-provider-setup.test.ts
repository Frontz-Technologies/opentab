import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getRowMock } = vi.hoisted(() => ({ getRowMock: vi.fn() }));

// A scope hands over a select chain that answers with the row.
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: unknown) => unknown) =>
    fn({
      select: () => ({
        from: () => ({ where: () => ({ limit: () => getRowMock() }) }),
      }),
    }),
}));

import { getAiSetupState } from "@/lib/ai/settings";

const ENVS = ["FEATURE_AI_CHAT", "AI_API_KEY", "AI_MODEL_CHAT"] as const;

const KEY = { apiKeyEncrypted: "cipher", apiKeyIv: "iv" };

describe("getAiSetupState", () => {
  beforeEach(() => {
    for (const k of ENVS) delete process.env[k];
    process.env.FEATURE_AI_CHAT = "on";
    getRowMock.mockReset();
  });

  afterEach(() => {
    for (const k of ENVS) delete process.env[k];
  });

  it("is off when the chat feature is not switched on", async () => {
    delete process.env.FEATURE_AI_CHAT;
    process.env.AI_API_KEY = "env-key";
    process.env.AI_MODEL_CHAT = "m";
    expect(await getAiSetupState("org-1")).toBe("off");
    expect(getRowMock).not.toHaveBeenCalled();
  });

  it("needs a key when there is no row and no deployment key", async () => {
    getRowMock.mockResolvedValue([]);
    expect(await getAiSetupState("org-1")).toBe("no_key");
  });

  it("needs a key when the switch is on but none is stored", async () => {
    getRowMock.mockResolvedValue([
      { enabled: true, apiKeyEncrypted: null, apiKeyIv: null, chatModel: "m" },
    ]);
    expect(await getAiSetupState("org-1")).toBe("no_key");
  });

  it("is off when the organisation switched the assistant off", async () => {
    getRowMock.mockResolvedValue([{ enabled: false, ...KEY, chatModel: "m" }]);
    expect(await getAiSetupState("org-1")).toBe("off");
  });

  it("needs a model when the organisation's key has none", async () => {
    getRowMock.mockResolvedValue([{ enabled: true, ...KEY, chatModel: null }]);
    expect(await getAiSetupState("org-1")).toBe("no_model");
  });

  it("is ready with the organisation's key and model", async () => {
    getRowMock.mockResolvedValue([{ enabled: true, ...KEY, chatModel: "m" }]);
    expect(await getAiSetupState("org-1")).toBe("ready");
  });

  it("is ready with a deployment key and model without reading the row", async () => {
    process.env.AI_API_KEY = "env-key";
    process.env.AI_MODEL_CHAT = "m";
    expect(await getAiSetupState("org-1")).toBe("ready");
    expect(getRowMock).not.toHaveBeenCalled();
  });

  it("needs a model when the deployment key has none anywhere", async () => {
    process.env.AI_API_KEY = "env-key";
    getRowMock.mockResolvedValue([{ enabled: false, chatModel: null }]);
    expect(await getAiSetupState("org-1")).toBe("no_model");
  });

  it("is ready with a deployment key and the organisation's model", async () => {
    process.env.AI_API_KEY = "env-key";
    getRowMock.mockResolvedValue([{ enabled: false, chatModel: "m" }]);
    expect(await getAiSetupState("org-1")).toBe("ready");
  });

  it("treats an empty AI_MODEL_CHAT as unset and uses the organisation's model", async () => {
    process.env.AI_API_KEY = "env-key";
    process.env.AI_MODEL_CHAT = "";
    getRowMock.mockResolvedValue([{ enabled: false, chatModel: "m" }]);
    expect(await getAiSetupState("org-1")).toBe("ready");
  });

  it("needs a model when AI_MODEL_CHAT is empty and the row has none", async () => {
    process.env.AI_API_KEY = "env-key";
    process.env.AI_MODEL_CHAT = "";
    getRowMock.mockResolvedValue([{ enabled: false, chatModel: null }]);
    expect(await getAiSetupState("org-1")).toBe("no_model");
  });
});
