import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations, aiSettings } from "@opentab/db/schema";

// Saving the AI base URL (AC-2, AC-4, AC-5, AC-6, AC-7): role gating,
// validation with message codes, key clearing, env override, no key in logs.

const { dbHolder, getSessionMock, assertPublicAddressMock, logCalls } =
  vi.hoisted(() => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getSessionMock: vi.fn(),
    assertPublicAddressMock: vi.fn(),
    logCalls: [] as unknown[][],
  }));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/ai/encryption", () => ({
  encryptApiKey: (key: string) => ({
    encrypted: `enc:${key.length}`,
    iv: "iv-new",
    last4: key.slice(-4),
  }),
  decryptApiKey: () => "decrypted",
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

import { updateAiSettings as updateAction } from "@/lib/actions/ai-settings";

/** The result in the words these tests were written in. */
async function updateAiSettings(raw: unknown) {
  const r = await updateAction(raw);
  if (r.ok) return { success: true as const, keyCleared: r.data.keyCleared };
  if (r.error.code === "forbidden")
    return { success: false as const, error: "forbidden" };
  const field = r.error.issues?.find((i) => i.path === "baseUrl");
  return {
    success: false as const,
    error: field ? { baseUrl: [field.message] } : r.error.code,
  };
}

const SECRET_KEY = "sk-super-secret-value-9999";
const ENVS = [
  "AI_API_KEY",
  "OPENROUTER_API_KEY",
  "AI_BASE_URL",
  "AI_ALLOW_PRIVATE_BASE_URL",
] as const;

function session(orgId: string, role: string) {
  return {
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role,
    org: { id: orgId, countryCode: "GR" },
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    chatModel: "m-chat",
    extractionModel: "m-extract",
    apiKey: "",
    receiptExtractionEnabled: true,
    ...overrides,
  };
}

describe("updateAiSettings base URL", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;

  async function readRow(orgId: string) {
    const [r] = await dbHolder.current
      .select()
      .from(aiSettings)
      .where(eq(aiSettings.orgId, orgId));
    return r;
  }

  async function resetRows() {
    await dbHolder.current.delete(aiSettings);
    await dbHolder.current.insert(aiSettings).values({
      orgId: orgAId,
      enabled: true,
      apiKeyEncrypted: "old-cipher",
      apiKeyIv: "old-iv",
      apiKeyLast4: "0000",
      baseUrl: "https://old.example.com/v1",
    });
    await dbHolder.current.insert(aiSettings).values({
      orgId: orgBId,
      enabled: true,
      apiKeyEncrypted: "b-cipher",
      apiKeyIv: "b-iv",
      apiKeyLast4: "BBBB",
      baseUrl: "https://b.example.com/v1",
    });
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [a] = await ctx.db
      .insert(organisations)
      .values(
        testOrg({ name: "Org A", slug: "org-a-ai-375", countryCode: "GR" }),
      )
      .returning();
    const [b] = await ctx.db
      .insert(organisations)
      .values(
        testOrg({ name: "Org B", slug: "org-b-ai-375", countryCode: "GR" }),
      )
      .returning();
    orgAId = a.id;
    orgBId = b.id;
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(async () => {
    for (const k of ENVS) delete process.env[k];
    getSessionMock.mockReset();
    assertPublicAddressMock.mockReset();
    assertPublicAddressMock.mockResolvedValue({ address: "93.184.216.34" });
    logCalls.length = 0;
    getSessionMock.mockResolvedValue(session(orgAId, "owner"));
    await resetRows();
  });

  afterEach(() => {
    for (const k of ENVS) delete process.env[k];
  });

  it("saves a valid custom base URL, normalised, and keeps the key when the URL is unchanged", async () => {
    const result = await updateAiSettings(
      input({ baseUrl: "https://old.example.com/v1/" }),
    );
    expect(result).toMatchObject({ success: true, keyCleared: false });
    const row = await readRow(orgAId);
    expect(row.baseUrl).toBe("https://old.example.com/v1");
    expect(row.apiKeyEncrypted).toBe("old-cipher");
  });

  it("stores the default OpenRouter URL and an empty value as no base URL", async () => {
    await updateAiSettings(
      input({ baseUrl: "https://openrouter.ai/api/v1", apiKey: SECRET_KEY }),
    );
    expect((await readRow(orgAId)).baseUrl).toBeNull();

    await updateAiSettings(input({ baseUrl: "", apiKey: SECRET_KEY }));
    expect((await readRow(orgAId)).baseUrl).toBeNull();
  });

  it("keeps the stored base URL when the field is not sent", async () => {
    await updateAiSettings(input());
    expect((await readRow(orgAId)).baseUrl).toBe("https://old.example.com/v1");
  });

  it("clears the stored key when the URL changes without a new key", async () => {
    const result = await updateAiSettings(
      input({ baseUrl: "https://new.example.com/v1" }),
    );
    expect(result).toMatchObject({ success: true, keyCleared: true });
    const row = await readRow(orgAId);
    expect(row.baseUrl).toBe("https://new.example.com/v1");
    expect(row.apiKeyEncrypted).toBeNull();
    expect(row.apiKeyIv).toBeNull();
    expect(row.apiKeyLast4).toBeNull();
  });

  it.each([
    ["https://api.anthropic.com/v1", "https://api.openai.com/v1"],
    ["https://api.openai.com/v1", "https://eu.api.openai.com/v1"],
    [
      "https://api.openai.com/v1",
      "https://generativelanguage.googleapis.com/v1beta",
    ],
  ])(
    "clears the key when the provider changes from %s to %s",
    async (from, to) => {
      await updateAiSettings(input({ baseUrl: from, apiKey: SECRET_KEY }));
      const result = await updateAiSettings(input({ baseUrl: to }));
      expect(result).toMatchObject({ success: true, keyCleared: true });
      const row = await readRow(orgAId);
      expect(row.baseUrl).toBe(to);
      expect(row.apiKeyEncrypted).toBeNull();
    },
  );

  it("refuses a maker's own host with another path and keeps the row", async () => {
    const result = await updateAiSettings(
      input({ baseUrl: "https://api.anthropic.com" }),
    );
    expect(result).toEqual({
      success: false,
      error: { baseUrl: ["baseUrlErrorNativePath"] },
    });
    expect((await readRow(orgAId)).baseUrl).toBe("https://old.example.com/v1");
  });

  it("clears the key when switching back to the default endpoint", async () => {
    await updateAiSettings(input({ baseUrl: null }));
    const row = await readRow(orgAId);
    expect(row.baseUrl).toBeNull();
    expect(row.apiKeyEncrypted).toBeNull();
  });

  it("keeps the new key when the URL changes together with a key", async () => {
    const result = await updateAiSettings(
      input({ baseUrl: "https://new.example.com/v1", apiKey: SECRET_KEY }),
    );
    expect(result).toMatchObject({ success: true, keyCleared: false });
    const row = await readRow(orgAId);
    expect(row.apiKeyEncrypted).toBe(`enc:${SECRET_KEY.length}`);
    expect(row.apiKeyLast4).toBe("9999");
  });

  it.each([
    ["not a url", "baseUrlErrorInvalid"],
    ["https://x.example.com/v1?a=1", "baseUrlErrorInvalid"],
    ["http://x.example.com/v1", "baseUrlErrorScheme"],
    ["https://u:p@x.example.com/v1", "baseUrlErrorCredentials"],
  ])(
    "rejects %s with message code %s and stores nothing",
    async (url, code) => {
      const result = await updateAiSettings(input({ baseUrl: url }));
      expect(result).toEqual({ success: false, error: { baseUrl: [code] } });
      const row = await readRow(orgAId);
      expect(row.baseUrl).toBe("https://old.example.com/v1");
      expect(row.apiKeyEncrypted).toBe("old-cipher");
    },
  );

  it("rejects a host that resolves to a private address", async () => {
    const { UnsafeAddressError } = await import("@/lib/net-safety");
    assertPublicAddressMock.mockRejectedValue(new UnsafeAddressError("no"));
    const result = await updateAiSettings(
      input({ baseUrl: "https://internal.example.com/v1" }),
    );
    expect(result).toEqual({
      success: false,
      error: { baseUrl: ["baseUrlErrorPrivate"] },
    });
  });

  it("answers baseUrlErrorTimeout when the host name is not looked up in time", async () => {
    assertPublicAddressMock.mockRejectedValue(
      Object.assign(new Error("slow"), { code: "ETIMEDOUT" }),
    );
    const result = await updateAiSettings(
      input({ baseUrl: "https://slow.example.com/v1" }),
    );
    expect(result).toEqual({
      success: false,
      error: { baseUrl: ["baseUrlErrorTimeout"] },
    });
    expect((await readRow(orgAId)).baseUrl).toBe("https://old.example.com/v1");
  });

  it("passes the organisation as the lookup key", async () => {
    assertPublicAddressMock.mockResolvedValue(undefined);
    await updateAiSettings(input({ baseUrl: "https://new.example.com/v1" }));
    expect(assertPublicAddressMock).toHaveBeenCalledWith(
      "new.example.com",
      expect.objectContaining({ lookupKey: orgAId }),
    );
  });

  it("accepts a private http URL only with the deployment opt-in", async () => {
    const url = "http://127.0.0.1:11434/v1";
    expect((await updateAiSettings(input({ baseUrl: url }))).success).toBe(
      false,
    );

    process.env.AI_ALLOW_PRIVATE_BASE_URL = "true";
    expect((await updateAiSettings(input({ baseUrl: url }))).success).toBe(
      true,
    );
    expect((await readRow(orgAId)).baseUrl).toBe(url);
  });

  it("ignores the field and keeps the org value while AI_BASE_URL is set", async () => {
    process.env.AI_BASE_URL = "https://env.example.com/v1";
    const result = await updateAiSettings(
      input({ baseUrl: "https://new.example.com/v1" }),
    );
    expect(result).toMatchObject({ success: true, keyCleared: false });
    const row = await readRow(orgAId);
    expect(row.baseUrl).toBe("https://old.example.com/v1");
    expect(row.apiKeyEncrypted).toBe("old-cipher");
  });

  it("ignores the field while a deployment key is set", async () => {
    process.env.AI_API_KEY = "env-key";
    await updateAiSettings(input({ baseUrl: "https://new.example.com/v1" }));
    expect((await readRow(orgAId)).baseUrl).toBe("https://old.example.com/v1");
  });

  it.each(["member", "accountant", "viewer"])(
    "rejects the %s role, including a base-URL-only change",
    async (role) => {
      getSessionMock.mockResolvedValue(session(orgAId, role));
      await expect(
        updateAiSettings(input({ baseUrl: "https://new.example.com/v1" })),
      ).resolves.toMatchObject({ error: "forbidden" });
      expect((await readRow(orgAId)).baseUrl).toBe(
        "https://old.example.com/v1",
      );
    },
  );

  it("lets an admin change it", async () => {
    getSessionMock.mockResolvedValue(session(orgAId, "admin"));
    const result = await updateAiSettings(
      input({ baseUrl: "https://new.example.com/v1", apiKey: SECRET_KEY }),
    );
    expect(result.success).toBe(true);
  });

  it("does not touch another org's settings", async () => {
    await updateAiSettings(
      input({ baseUrl: "https://new.example.com/v1", apiKey: SECRET_KEY }),
    );
    const other = await readRow(orgBId);
    expect(other.baseUrl).toBe("https://b.example.com/v1");
    expect(other.apiKeyEncrypted).toBe("b-cipher");
  });

  it("never logs the API key", async () => {
    await updateAiSettings(
      input({ baseUrl: "https://new.example.com/v1", apiKey: SECRET_KEY }),
    );
    await updateAiSettings(input({ baseUrl: "http://bad.example.com" }));
    expect(logCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(logCalls)).not.toContain(SECRET_KEY);
  });
});
