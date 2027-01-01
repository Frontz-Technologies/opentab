import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const held = vi.hoisted(() => ({
  db: undefined as unknown,
  fetch: vi.fn<(...args: unknown[]) => Promise<Response>>(),
}));
vi.mock("@/lib/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit")>()),
  aiConnectionTestRateLimit: {
    consume: async () => ({ ok: true, remaining: 5 }),
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
// The metering writes through the application pool: point it at the test db.
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return held.db;
  },
}));
vi.mock("@/lib/ai/pinned-fetch", () => ({
  createPinnedFetch:
    () =>
    (...args: unknown[]) =>
      held.fetch(...args),
}));
vi.mock("@/lib/net-safety", async () => ({
  assertPublicAddress: vi.fn(async () => ({ address: "93.184.216.34" })),
  UnsafeAddressError: class UnsafeAddressError extends Error {},
}));
vi.mock("@/lib/ai/encryption", () => ({
  encryptApiKey: (key: string) => ({
    encrypted: "cipher",
    iv: "iv",
    last4: key.slice(-4),
  }),
  decryptApiKey: () => "decrypted-key",
}));

import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

// The real metering and the real provider; only the network is fake.

const execute = createExecutor(registry);

let db: Db;
let teardown: () => Promise<void>;

const completion = () =>
  new Response(
    JSON.stringify({
      id: "c1",
      object: "chat.completion",
      created: 1,
      model: "m1",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "hi" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

async function usageRows() {
  const r = (await db.execute(
    sql`select feature, key_source, status from ai_usage where org_id = ${ORG}`,
  )) as unknown as { rows: unknown[] };
  return r.rows as { feature: string; key_source: string; status: string }[];
}

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  const saved = await execute(
    "update_ai_settings",
    {
      enabled: true,
      chatModel: "m1",
      extractionModel: "m1",
      apiKey: "sk-test-key-4321",
      baseUrl: "https://llm.example.com/v1",
    },
    ctxFor(db),
  );
  expect(saved.ok).toBe(true);
});
afterAll(() => teardown());
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.execute(sql`delete from ai_usage`);
});

describe("test_ai_connection metering", () => {
  it("writes one connection_test row for a successful test", async () => {
    held.fetch = vi.fn(async () => completion());
    const r = await execute("test_ai_connection", {}, ctxFor(db));
    expect(r.ok).toBe(true);
    expect(held.fetch).toHaveBeenCalledTimes(1);
    expect(await usageRows()).toEqual([
      { feature: "connection_test", key_source: "org", status: "ok" },
    ]);
  });

  it("over the deployment budget: budget_exceeded, and no request is sent", async () => {
    held.fetch = vi.fn(async () => completion());
    vi.stubEnv("AI_API_KEY", "deployment-key");
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "1");
    vi.stubEnv(
      "AI_MODEL_PRICES",
      JSON.stringify({ m1: { input: 2, output: 8 } }),
    );
    await db.execute(sql`
      insert into ai_usage (org_id, feature, provider, model, status, key_source, cost_micros, occurred_at)
      values (${ORG}, 'chat', 'test', 'm1', 'ok', 'deployment', 5000000, now())
    `);
    const r = await execute("test_ai_connection", {}, ctxFor(db));
    expect(r).toMatchObject({
      ok: true,
      data: { chat: { ok: false, code: "budget_exceeded" } },
    });
    expect(held.fetch).not.toHaveBeenCalled();
    expect(await usageRows()).toHaveLength(1);
  });
});
