import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

const seen = vi.hoisted(() => ({
  tenantOpen: undefined as boolean | undefined,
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
