import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit")>()),
  aiConnectionTestRateLimit: {
    consume: async () => ({ ok: true, remaining: 5 }),
  },
}));
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

const seen = vi.hoisted(() => ({
  tenantOpen: undefined as boolean | undefined,
  lookupTenantOpen: undefined as boolean | undefined,
  /** The calls a recording db has seen so far; read at each lookup. */
  watch: undefined as string[] | undefined,
  /** What `watch` held at each lookup. */
  callsAtLookup: [] as string[][],
}));
vi.mock("ai", async (importOriginal) => {
  const { currentTenant } = await import("@/lib/tenancy");
  return {
    ...(await importOriginal<typeof import("ai")>()),
    generateText: vi.fn(async () => {
      seen.tenantOpen = currentTenant() !== undefined;
      return { text: "hi" };
    }),
  };
});
const providerCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/ai/provider", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ai/provider")>();
  return {
    ...real,
    createAiProvider: (...args: Parameters<typeof real.createAiProvider>) => {
      providerCalls.push(args);
      return real.createAiProvider(...args);
    },
  };
});
vi.mock("@/lib/net-safety", async () => {
  const { currentTenant } = await import("@/lib/tenancy");
  return {
    assertPublicAddress: vi.fn(async () => {
      seen.lookupTenantOpen = currentTenant() !== undefined;
      if (seen.watch) seen.callsAtLookup.push([...seen.watch]);
      return { address: "93.184.216.34" };
    }),
    UnsafeAddressError: class UnsafeAddressError extends Error {},
  };
});
vi.mock("@/lib/ai/encryption", () => ({
  encryptApiKey: (key: string) => ({
    encrypted: "cipher",
    iv: "iv",
    last4: key.slice(-4),
  }),
  decryptApiKey: () => "decrypted-key",
}));

import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { aiSettings } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { recordingDb } from "../helpers/recording-db";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const execute = createExecutor(registry);
const KEY = "sk-very-secret-key-4321";

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

const row = async () =>
  (await db.select().from(aiSettings).where(eq(aiSettings.orgId, ORG)))[0];

describe("ai settings capabilities", () => {
  it("is a patch: a field left out keeps its value, the key never comes back", async () => {
    const first = await execute(
      "update_ai_settings",
      {
        enabled: true,
        chatModel: "m-chat",
        extractionModel: "m-x",
        apiKey: KEY,
      },
      ctxFor(db),
    );
    expect(first.ok).toBe(true);
    expect(JSON.stringify(first)).not.toContain(KEY);
    const second = await execute(
      "update_ai_settings",
      { enabled: false },
      ctxFor(db),
    );
    expect(second.ok).toBe(true);
    expect(await row()).toMatchObject({
      enabled: false,
      chatModel: "m-chat",
      extractionModel: "m-x",
      apiKeyLast4: "4321",
    });
  });

  it("clears the stored key when the endpoint changes without a new key, and writes only what was sent", async () => {
    await execute(
      "update_ai_settings",
      { apiKey: KEY, baseUrl: null, chatModel: "m-chat" },
      ctxFor(db),
    );
    const r = await execute(
      "update_ai_settings",
      { baseUrl: "https://llm.example.com/v1" },
      ctxFor(db),
    );
    expect(r.ok && (r.data as { keyCleared: boolean }).keyCleared).toBe(true);
    expect(await row()).toMatchObject({
      apiKeyEncrypted: null,
      baseUrl: "https://llm.example.com/v1",
      chatModel: "m-chat",
    });
    await execute("update_ai_settings", { apiKey: KEY }, ctxFor(db));
  });

  it("takes the organisation's lock before it reads the row, on every save", async () => {
    for (const body of [
      { enabled: true },
      { apiKey: KEY },
      { chatModel: "m-chat" },
    ]) {
      const { db: recording, calls } = recordingDb(db);
      const r = await execute("update_ai_settings", body, ctxFor(recording));
      expect(r.ok).toBe(true);
      const lock = calls.indexOf("lock");
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf("select")).toBeGreaterThan(lock);
    }
  });

  it("looks the endpoint up with no transaction open, and can be previewed", async () => {
    seen.lookupTenantOpen = undefined;
    const r = await execute(
      "update_ai_settings",
      { baseUrl: "https://llm.example.com/v1" },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect(seen.lookupTenantOpen).toBe(false);
    const planned = await execute(
      "update_ai_settings",
      { baseUrl: "https://other.example.com/v1" },
      ctxFor(db),
      { dryRun: true },
    );
    expect(planned.ok && planned.dryRun).toBe(true);
    expect((await row()).baseUrl).toBe("https://llm.example.com/v1");
  });

  it("opens no transaction and takes no lock while the endpoint is looked up", async () => {
    const { db: recording, calls } = recordingDb(db);
    seen.watch = calls;
    seen.callsAtLookup = [];
    const r = await execute(
      "update_ai_settings",
      { baseUrl: "https://llm.example.com/v1" },
      ctxFor(recording),
    );
    seen.watch = undefined;
    expect(r.ok).toBe(true);
    // Looked up at least once, before any call of a transaction, lock included.
    expect(seen.callsAtLookup.length).toBeGreaterThan(0);
    expect(seen.callsAtLookup.every((c) => c.length === 0)).toBe(true);
    expect(calls).toContain("lock");
  });

  it.each(["update_ai_settings", "delete_ai_api_key"])(
    "%s refreshes the app layout, where the assistant panel reads its setup",
    (name) => {
      const targets = registry.get(name)!.revalidate!({}, {});
      expect(targets).toContainEqual({ path: "/", layout: true });
    },
  );

  it("puts the key delete at tier R3, web only", () => {
    const c = registry.get("delete_ai_api_key")!;
    expect([c.risk, [...c.surfaces]]).toEqual(["R3", ["web"]]);
  });

  it("refuses unknown fields and keeps the key off the agent and mcp", async () => {
    const extra = await execute(
      "update_ai_settings",
      { enabled: true, orgId: "x" },
      ctxFor(db),
    );
    expect(extra.ok).toBe(false);
    for (const channel of ["agent", "mcp"] as const) {
      for (const name of [
        "update_ai_settings",
        "delete_ai_api_key",
        "test_ai_connection",
        "check_model_capabilities",
      ] as const) {
        const r = await execute(name, { apiKey: KEY }, ctxFor(db, { channel }));
        expect(r.ok === false && r.error.code).toBe("unavailable");
      }
    }
  });

  it("refuses a member for every capability and writes nothing", async () => {
    for (const name of [
      "update_ai_settings",
      "delete_ai_api_key",
      "test_ai_connection",
      "check_model_capabilities",
    ] as const) {
      const r = await execute(
        name,
        { model: "m" },
        ctxFor(db, { role: "member" }),
      );
      expect(r.ok === false && r.error.code).toBe("forbidden");
    }
    expect((await row()).apiKeyLast4).toBe("4321");
  });

  it("tests the connection with no transaction open", async () => {
    const r = await execute("test_ai_connection", {}, ctxFor(db));
    expect(r.ok).toBe(true);
    expect(seen.tenantOpen).toBe(false);
  });

  it("meters the connection test as connection_test with its key source", async () => {
    providerCalls.length = 0;
    await execute("test_ai_connection", {}, ctxFor(db));
    // One call for the chat model and one for the extraction model.
    expect(providerCalls).toHaveLength(2);
    for (const call of providerCalls) {
      expect(call[3]).toEqual({
        orgId: ORG,
        feature: "connection_test",
        keySource: "org",
      });
    }
  });

  it("deletes the key and keeps the other settings", async () => {
    const r = await execute("delete_ai_api_key", {}, ctxFor(db));
    expect(r.ok).toBe(true);
    expect(await row()).toMatchObject({
      apiKeyEncrypted: null,
      apiKeyLast4: null,
      chatModel: "m-chat",
    });
  });
});
