import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations, aiSettings } from "@opentab/db/schema";

// Verifies the base URL reaches the provider, failures map to message codes
// (never the raw message), invalid env URLs fail before any request, and roles
// are gated.

const {
  dbHolder,
  getSessionMock,
  assertPublicAddressMock,
  generateTextMock,
  createAiProviderMock,
  logCalls,
  pinnedFetch,
  consumeMock,
} = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  assertPublicAddressMock: vi.fn(),
  generateTextMock: vi.fn(),
  createAiProviderMock: vi.fn(),
  logCalls: [] as unknown[][],
  pinnedFetch: vi.fn(),
  consumeMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: generateTextMock,
}));
vi.mock("@/lib/rate-limit", () => ({
  aiConnectionTestRateLimit: { consume: consumeMock },
}));
vi.mock("@/lib/ai/pinned-fetch", () => ({
  createPinnedFetch: () => pinnedFetch,
}));
vi.mock("@/lib/ai/provider", () => ({
  createAiProvider: createAiProviderMock,
}));
vi.mock("@/lib/ai/encryption", () => ({
  encryptApiKey: () => ({ encrypted: "x", iv: "y", last4: "1234" }),
  decryptApiKey: () => "decrypted-db-key",
}));
vi.mock("@/lib/net-safety", () => ({
  assertPublicAddress: assertPublicAddressMock,
  UnsafeAddressError: class UnsafeAddressError extends Error {},
}));
vi.mock("@/lib/logging", () => {
  const record =
    (level: string) =>
    (...args: unknown[]) =>
      logCalls.push([level, ...args]);
  return {
    currentTraceId: () => undefined,
    createLogger: () => ({
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
      debug: record("debug"),
      time: () => () => {},
    }),
  };
});

import { testAiConnection as testAction } from "@/lib/actions/ai-settings";

let orgId = "";

/** The result in the words these tests were written in. */
async function testAiConnection(input: unknown = {}) {
  const r = await testAction(input);
  if (r.ok) {
    const failed = [r.data.chat, r.data.extraction].find((o) => o && !o.ok);
    if (failed && !failed.ok) {
      return { success: false as const, errorCode: failed.code };
    }
    return { success: true as const };
  }
  if (r.error.code === "forbidden")
    return { success: false as const, error: "forbidden" };
  const reason = r.error.issues?.find((i) => i.path === "reason")?.message;
  return { success: false as const, errorCode: reason };
}

/** Replaces the org's settings row. */
async function setRow(values: Record<string, unknown> | null) {
  await dbHolder.current.delete(aiSettings);
  if (values) {
    await dbHolder.current
      .insert(aiSettings)
      .values({ orgId, ...values } as never);
  }
}
import { classifyAiConnectionError } from "@/lib/ai/connection-error";
import { AiBudgetExceededError, AiConfigError } from "@/lib/ai-usage";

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
    baseUrl: "https://llm.example.com/v1",
    ...overrides,
  };
}

function session(role = "owner") {
  return { role, org: { id: orgId }, user: { id: "u1" } };
}

let teardown: () => Promise<void>;
beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
  const [org] = await ctx.db
    .insert(organisations)
    .values(testOrg({ name: "Org", slug: "ai-test-conn" }))
    .returning();
  orgId = org.id;
});
afterAll(async () => {
  await teardown();
});

beforeEach(async () => {
  for (const k of ENVS) delete process.env[k];
  getSessionMock.mockReset();
  generateTextMock.mockReset();
  generateTextMock.mockResolvedValue({ text: "hi", toolCalls: [{}] });
  consumeMock.mockReset();
  consumeMock.mockResolvedValue({ ok: true, remaining: 5 });
  createAiProviderMock.mockReset();
  assertPublicAddressMock.mockReset();
  logCalls.length = 0;
  assertPublicAddressMock.mockResolvedValue({ address: "93.184.216.34" });
  createAiProviderMock.mockReturnValue({ provider: "mock" });
  await setRow(row());
  getSessionMock.mockResolvedValue(session());
});

afterEach(() => {
  for (const k of ENVS) delete process.env[k];
});

describe("testAiConnection", () => {
  it("passes the configured base URL to the provider and succeeds", async () => {
    const result = await testAiConnection();

    expect(result).toEqual({ success: true });
    expect(createAiProviderMock).toHaveBeenCalledWith(
      "decrypted-db-key",
      "m-chat",
      "https://llm.example.com/v1",
      expect.objectContaining({ feature: "connection_test" }),
    );
  });

  it("asks for at least 16 output tokens, the least OpenAI's Responses format takes", async () => {
    await setRow(
      row({ baseUrl: "https://api.openai.com/v1", chatModel: null }),
    );
    const realAi = await vi.importActual<typeof import("ai")>("ai");
    const realProvider =
      await vi.importActual<typeof import("@/lib/ai/provider")>(
        "@/lib/ai/provider",
      );
    createAiProviderMock.mockImplementation(realProvider.createAiProvider);
    generateTextMock.mockImplementation((options) =>
      realAi.generateText(options),
    );
    pinnedFetch.mockResolvedValue(
      Response.json({
        id: "resp_1",
        created_at: 1,
        model: "m",
        usage: { input_tokens: 1, output_tokens: 1 },
        output: [
          {
            type: "message",
            id: "msg_1",
            role: "assistant",
            content: [{ type: "output_text", text: "hi", annotations: [] }],
          },
        ],
      }),
    );

    const result = await testAiConnection();

    expect(result).toEqual({ success: true });
    const body = JSON.parse(String(pinnedFetch.mock.calls[0][1].body));
    expect(body.max_output_tokens).toBeGreaterThanOrEqual(16);
  });

  it("returns a code, not the raw message, and logs only the code and host", async () => {
    const leaked = "internal-host.corp:9000 said: secret body";
    generateTextMock.mockRejectedValue(
      Object.assign(new Error(leaked), { statusCode: 401 }),
    );

    const result = await testAiConnection();

    expect(result).toEqual({ success: false, errorCode: "auth_failed" });
    expect(JSON.stringify(result)).not.toContain("internal-host");
    expect(JSON.stringify(logCalls)).not.toContain("internal-host");
    expect(JSON.stringify(logCalls)).not.toContain("decrypted-db-key");
    const errorLog = logCalls.find(([lvl]) => lvl === "error");
    expect(errorLog?.[2]).toMatchObject({
      errorCode: "auth_failed",
      host: "llm.example.com",
    });
  });

  it("rejects an invalid AI_BASE_URL from env at use time with no request", async () => {
    process.env.AI_BASE_URL = "http://10.0.0.5/v1";

    const result = await testAiConnection();

    expect(result).toEqual({ success: false, errorCode: "base_url_rejected" });
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(createAiProviderMock).not.toHaveBeenCalled();
    const warning = logCalls.find(([lvl]) => lvl === "warn");
    expect(warning?.[1]).toBe("AI base URL rejected at use time");
    expect(warning?.[2]).toMatchObject({ reason: "scheme" });
  });

  it("rejects an env URL that resolves to a private address, no request", async () => {
    const { UnsafeAddressError } = await import("@/lib/net-safety");
    assertPublicAddressMock.mockRejectedValue(new UnsafeAddressError("no"));
    process.env.AI_BASE_URL = "https://rebinds.example.com/v1";

    const result = await testAiConnection();

    expect(result).toEqual({ success: false, errorCode: "base_url_rejected" });
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("answers timeout, not rejected, when the host name is not looked up in time", async () => {
    assertPublicAddressMock.mockRejectedValue(
      Object.assign(new Error("slow"), { code: "ETIMEDOUT" }),
    );
    process.env.AI_BASE_URL = "https://slow.example.com/v1";

    const result = await testAiConnection();

    expect(result).toEqual({ success: false, errorCode: "timeout" });
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("answers timeout, not no key, when only the extraction model is set and its host name is too slow", async () => {
    await setRow(row({ chatModel: null }));
    assertPublicAddressMock.mockRejectedValue(
      Object.assign(new Error("slow"), { code: "ETIMEDOUT" }),
    );

    const result = await testAiConnection();

    expect(result).toEqual({ success: false, errorCode: "timeout" });
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("looks the host name up once, and answers timeout, when both models are set and the name is too slow", async () => {
    assertPublicAddressMock.mockRejectedValue(
      Object.assign(new Error("slow"), { code: "ETIMEDOUT" }),
    );

    const result = await testAiConnection();

    expect(result).toEqual({ success: false, errorCode: "timeout" });
    expect(assertPublicAddressMock).toHaveBeenCalledTimes(1);
  });

  it("reports a saved http URL as rejected once the private opt-in is off", async () => {
    await setRow(row({ baseUrl: "http://192.168.1.5/v1" }));

    const result = await testAiConnection();

    expect(result).toEqual({ success: false, errorCode: "base_url_rejected" });
    expect(createAiProviderMock).not.toHaveBeenCalled();
  });

  it("still says no key when there is no key, even with a rejected URL", async () => {
    await setRow(
      row({
        apiKeyEncrypted: null,
        apiKeyIv: null,
        baseUrl: "http://10.0.0.5",
      }),
    );

    const result = await testAiConnection();

    expect(result).toEqual({ success: false, errorCode: "no_api_key" });
  });

  it.each(["member", "accountant", "viewer"])(
    "rejects the %s role",
    async (role) => {
      getSessionMock.mockResolvedValue(session(role));
      await expect(testAiConnection()).resolves.toMatchObject({
        error: "forbidden",
      });
      expect(generateTextMock).not.toHaveBeenCalled();
    },
  );
});

describe("testAiConnection: what it refuses and what it never does", () => {
  const TYPED = "sk-typed-never-stored-9999";
  const reason = async (input?: unknown) => {
    const r = await testAction(input ?? {});
    return r.ok
      ? "ok"
      : r.error.issues?.find((i) => i.path === "reason")?.message;
  };
  const savedRow = async () => {
    const [saved] = await dbHolder.current.select().from(aiSettings);
    return saved;
  };

  it("refuses the shared demo account before any request", async () => {
    getSessionMock.mockResolvedValue({
      ...session(),
      user: { id: "u1", isDemo: true },
    });
    expect(await reason()).toBe("demo");
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(consumeMock).not.toHaveBeenCalled();
  });

  it("refuses when the rate limit is spent, and when its store is down", async () => {
    consumeMock.mockResolvedValue({
      ok: false,
      unavailable: false,
      retryAfterSec: 30,
    });
    expect(await reason()).toBe("rate_limited");
    consumeMock.mockResolvedValue({
      ok: false,
      unavailable: true,
      retryAfterSec: 5,
    });
    // A store that is down is not "too many tests".
    expect(await reason()).toBe("rate_limit_unavailable");
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(consumeMock).toHaveBeenCalledWith(orgId);
  });

  it("sends the chat model a tool and requires a call; the extraction model plain text", async () => {
    expect(await reason()).toBe("ok");
    const [chatCall, extractionCall] = generateTextMock.mock.calls.map(
      (c) => c[0],
    );
    expect(chatCall.toolChoice).toBe("required");
    expect(Object.keys(chatCall.tools)).toEqual(["record_greeting"]);
    expect(extractionCall.tools).toBeUndefined();
    expect(chatCall.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it("says no tool calling when the model answers without a call, naming the model", async () => {
    generateTextMock.mockResolvedValueOnce({ text: "hi", toolCalls: [] });
    const r = await testAction();
    expect(r.ok && r.data).toEqual({
      chat: { ok: false, code: "no_tools" },
      extraction: { ok: true },
    });
  });

  it.each([
    [{ statusCode: 401 }, "auth_failed"],
    [
      { statusCode: 404, responseBody: '{"error":"model not found"}' },
      "model_unknown",
    ],
    [{ code: "ECONNREFUSED" }, "unreachable"],
    [{ statusCode: 400, responseBody: "tools are not supported" }, "no_tools"],
  ])("answers %j with %s", async (fields, code) => {
    generateTextMock.mockRejectedValueOnce(
      Object.assign(new Error("x"), fields),
    );
    const r = await testAction();
    expect(r.ok && r.data.chat).toEqual({ ok: false, code });
  });

  it("never puts the key, the provider's answer or an internal address in the answer or the logs", async () => {
    const leak = `host 10.1.2.3:8443 echoed ${TYPED} and DECRYPTED body`;
    generateTextMock.mockRejectedValue(
      Object.assign(new Error(leak), {
        statusCode: 401,
        responseBody: leak,
        url: "http://10.1.2.3:8443/v1",
      }),
    );
    const r = await testAction({ apiKey: TYPED });
    const seen = JSON.stringify([r, logCalls]);
    expect(seen).not.toContain(TYPED);
    expect(seen).not.toContain("10.1.2.3");
    expect(seen).not.toContain("DECRYPTED");
    expect(seen).not.toContain("decrypted-db-key");
    expect(r.ok && r.data.chat).toEqual({ ok: false, code: "auth_failed" });
  });

  it("checks a typed address like the assistant does, before any request", async () => {
    expect(await reason({ baseUrl: "http://10.0.0.5/v1", apiKey: TYPED })).toBe(
      "base_url_rejected",
    );
    const { UnsafeAddressError } = await import("@/lib/net-safety");
    assertPublicAddressMock.mockRejectedValue(new UnsafeAddressError("no"));
    expect(
      await reason({
        baseUrl: "https://rebinds.example.com/v1",
        apiKey: TYPED,
      }),
    ).toBe("base_url_rejected");
    expect(
      await reason({ baseUrl: "https://api.anthropic.com", apiKey: TYPED }),
    ).toBe("base_url_rejected");
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("names what is wrong with the address, in the words the settings page uses", async () => {
    const issue = async (input: unknown) => {
      const r = await testAction(input);
      return r.ok
        ? "ok"
        : r.error.issues?.find((i) => i.path === "baseUrl")?.message;
    };
    expect(await issue({ baseUrl: "http://10.0.0.5/v1", apiKey: TYPED })).toBe(
      "baseUrlErrorScheme",
    );
    expect(
      await issue({ baseUrl: "https://api.anthropic.com", apiKey: TYPED }),
    ).toBe("baseUrlErrorNativePath");
    // A host name that does not exist (a typo) is not a malformed URL.
    assertPublicAddressMock.mockRejectedValue(
      Object.assign(new Error("nx"), { code: "ENOTFOUND" }),
    );
    expect(
      await issue({ baseUrl: "https://llm.exmaple.com/v1", apiKey: TYPED }),
    ).toBe("baseUrlErrorNotFound");
    expect(await issue({ baseUrl: "not a url", apiKey: TYPED })).toBe(
      "baseUrlErrorInvalid",
    );
    const { UnsafeAddressError } = await import("@/lib/net-safety");
    assertPublicAddressMock.mockRejectedValue(new UnsafeAddressError("no"));
    expect(
      await issue({ baseUrl: "https://rebinds.example.com/v1", apiKey: TYPED }),
    ).toBe("baseUrlErrorPrivate");
    await setRow(row({ baseUrl: "http://192.168.1.5/v1" }));
    expect(await issue({})).toBe("baseUrlErrorScheme");
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("uses the deployment's model, key and address over typed ones", async () => {
    process.env.AI_MODEL_CHAT = "env-chat";
    process.env.AI_MODEL_EXTRACTION = "env-extract";
    process.env.AI_API_KEY = "env-key-1111";
    process.env.AI_BASE_URL = "https://env.example.com/v1";
    await testAction({
      apiKey: TYPED,
      baseUrl: "https://typed.example.com/v1",
      chatModel: "typed-chat",
      extractionModel: "typed-extract",
    });
    const calls = createAiProviderMock.mock.calls.map((c) => c.slice(0, 3));
    expect(calls).toContainEqual([
      "env-key-1111",
      "env-chat",
      "https://env.example.com/v1",
    ]);
    expect(calls).toContainEqual([
      "env-key-1111",
      "env-extract",
      "https://env.example.com/v1",
    ]);
    expect(JSON.stringify(calls)).not.toContain("typed");
  });

  it("with only a deployment key, a typed address is ignored and the key goes to the deployment's own", async () => {
    process.env.AI_API_KEY = "env-key-2222";
    await testAction({ baseUrl: "https://typed.example.com/v1" });
    const [apiKey, , baseUrl] = createAiProviderMock.mock.calls[0];
    expect(apiKey).toBe("env-key-2222");
    expect(baseUrl).toBeUndefined();
  });

  it("never sends the saved key to an address it was not saved for", async () => {
    expect(await reason({ baseUrl: "https://other.example.com/v1" })).toBe(
      "key_needed",
    );
    expect(createAiProviderMock).not.toHaveBeenCalled();
  });

  it("tests a typed key and models as typed, and stores none of it", async () => {
    const before = await savedRow();
    expect(
      await reason({
        apiKey: TYPED,
        baseUrl: "https://other.example.com/v1",
        chatModel: "typed-chat",
        extractionModel: "typed-extract",
      }),
    ).toBe("ok");
    expect(createAiProviderMock).toHaveBeenCalledWith(
      TYPED,
      "typed-chat",
      "https://other.example.com/v1",
      expect.objectContaining({ feature: "connection_test" }),
    );
    expect(await savedRow()).toEqual(before);
  });

  it("keeps the saved key and settings after a failed test", async () => {
    const before = await savedRow();
    generateTextMock.mockRejectedValue(
      Object.assign(new Error("x"), { statusCode: 401 }),
    );
    await testAction({ apiKey: TYPED, chatModel: "typed-chat" });
    await testAction();
    const after = await savedRow();
    expect(after).toEqual(before);
    expect(after.apiKeyEncrypted).toBe("ciphertext");
  });
});

describe("classifyAiConnectionError", () => {
  const net = (code: string) =>
    Object.assign(new TypeError("fetch failed"), { cause: { code } });

  it.each([
    [Object.assign(new Error("x"), { statusCode: 401 }), "auth_failed"],
    [Object.assign(new Error("x"), { statusCode: 403 }), "auth_failed"],
    [
      Object.assign(new Error("x"), {
        statusCode: 400,
        responseBody:
          '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","details":[{"reason":"API_KEY_INVALID"}]}}',
      }),
      "auth_failed",
    ],
    [
      Object.assign(new Error("x"), {
        statusCode: 400,
        responseBody: '{"error":{"message":"Unknown field"}}',
      }),
      "bad_response",
    ],
    [Object.assign(new Error("x"), { statusCode: 500 }), "bad_response"],
    [Object.assign(new Error("x"), { statusCode: 404 }), "bad_response"],
    [
      Object.assign(new Error("x"), {
        statusCode: 404,
        responseBody: '{"error":{"message":"The model `zzz` does not exist"}}',
      }),
      "model_unknown",
    ],
    [
      Object.assign(new Error("x"), {
        statusCode: 400,
        responseBody: '{"error":{"message":"zzz does not support tools"}}',
      }),
      "no_tools",
    ],
    [net("ECONNREFUSED"), "unreachable"],
    [net("ENOTFOUND"), "unreachable"],
    [net("ETIMEDOUT"), "timeout"],
    [
      Object.assign(new Error("Request timed out"), { name: "SafeFetchError" }),
      "timeout",
    ],
    [
      Object.assign(new Error("Redirects are not allowed"), {
        name: "SafeFetchError",
      }),
      "redirect",
    ],
    [
      Object.assign(new Error("Only https URLs are allowed"), {
        name: "SafeFetchError",
      }),
      "blocked_address",
    ],
    [
      Object.assign(new Error("Refusing to connect"), {
        name: "UnsafeAddressError",
      }),
      "blocked_address",
    ],
    [Object.assign(new Error("x"), { name: "AbortError" }), "timeout"],
    [
      Object.assign(new Error("x"), { name: "NoObjectGeneratedError" }),
      "bad_response",
    ],
    [
      Object.assign(new Error("retries"), {
        lastError: Object.assign(new Error("x"), { statusCode: 401 }),
      }),
      "auth_failed",
    ],
    [new AiBudgetExceededError(), "budget_exceeded"],
    [new AiConfigError(), "ai_config"],
    [
      Object.assign(new Error("retries"), {
        lastError: new AiBudgetExceededError(),
      }),
      "budget_exceeded",
    ],
    [new Error("something odd"), "failed"],
    ["not an error", "failed"],
  ])("maps %# to %s", (error, code) => {
    expect(classifyAiConnectionError(error)).toBe(code);
  });
});
