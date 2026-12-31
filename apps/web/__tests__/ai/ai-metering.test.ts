import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const estimateFails = vi.hoisted(() => ({ on: false }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/ai-usage/estimate", async (orig) => {
  const actual = await orig<typeof import("@/lib/ai-usage/estimate")>();
  return {
    ...actual,
    withEstimate: (...args: Parameters<typeof actual.withEstimate>) => {
      if (estimateFails.on) throw new Error("estimate broke");
      return actual.withEstimate(...args);
    },
  };
});

import { generateText, simulateReadableStream, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { sql } from "drizzle-orm";
import {
  asRole,
  createTestDb,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createOpenAI } from "@ai-sdk/openai";
import {
  AiBudgetExceededError,
  AiDemoUnavailableError,
  AiConfigError,
  findAiLimitError,
  meteredModel,
} from "@/lib/ai-usage";
import { FILE_PART_TOKENS } from "@/lib/ai-usage/estimate";

let raw: TestDatabase;
let db: Db;
let teardown: () => Promise<void>;

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ORG_DEMO = "33333333-3333-4333-8333-333333333333";

const usage = {
  inputTokens: {
    total: 1200,
    noCache: 1000,
    cacheRead: 200,
    cacheWrite: undefined,
  },
  outputTokens: { total: 300, text: 250, reasoning: 50 },
};

const answer = () => ({
  content: [{ type: "text" as const, text: "hi" }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage,
  warnings: [],
});

function mockModel(modelId = "m1", doGenerate = vi.fn(async () => answer())) {
  return new MockLanguageModelV4({
    provider: "test",
    modelId,
    doGenerate,
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "text-start" as const, id: "1" },
          { type: "text-delta" as const, id: "1", delta: "hi" },
          { type: "text-end" as const, id: "1" },
          {
            type: "finish" as const,
            finishReason: { unified: "stop" as const, raw: undefined },
            usage,
          },
        ],
      }),
    }),
  });
}

const meta = (keySource: "deployment" | "org" = "deployment") => ({
  orgId: ORG_A,
  feature: "chat" as const,
  keySource,
});

// Reads and writes as the table owner, then goes back to the app role.
async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await resetRole(raw);
  try {
    return await fn();
  } finally {
    await asRole(raw, "opentab_app");
  }
}

async function rows(orgId: string) {
  return asOwner(async () => {
    const result = await raw.execute(
      sql`select * from ai_usage where org_id = ${orgId} order by occurred_at`,
    );
    return result.rows as Record<string, unknown>[];
  });
}

async function seed(
  orgId: string,
  keySource: string,
  costMicros: number,
  occurredAt: Date = new Date(),
) {
  await asOwner(() =>
    raw.execute(sql`
      insert into ai_usage (org_id, feature, provider, model, status, key_source, cost_micros, occurred_at)
      values (${orgId}, 'chat', 'test', 'm1', 'ok', ${keySource}, ${costMicros}, ${occurredAt.toISOString()})
    `),
  );
}

beforeAll(async () => {
  const t = await createTestDb();
  raw = t.db;
  db = t.db as unknown as Db;
  teardown = t.teardown;
  await db.insert(organisations).values([
    testOrg({
      id: ORG_A,
      name: "Org A",
      slug: "org-a",
      defaultCurrency: "EUR",
    }),
    testOrg({
      id: ORG_B,
      name: "Org B",
      slug: "org-b",
      defaultCurrency: "EUR",
    }),
    testOrg({
      id: ORG_DEMO,
      name: "Demo",
      slug: "demo",
      defaultCurrency: "EUR",
      isDemo: true,
    }),
  ]);
});

afterAll(() => teardown());

beforeEach(async () => {
  await asRole(raw, "opentab_app");
  delete process.env.AI_MONTHLY_BUDGET_USD;
  process.env.AI_MODEL_PRICES = JSON.stringify({ m1: { input: 2, output: 8 } });
  estimateFails.on = false;
});

afterEach(async () => {
  await resetRole(raw);
  await raw.execute(sql`delete from ai_usage`);
});

describe("meteredModel", () => {
  it("records a generate call", async () => {
    const model = meteredModel(mockModel(), meta(), { base: db });
    await generateText({ model, prompt: "x" });
    const all = await rows(ORG_A);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      input_tokens: 1200,
      cached_input_tokens: 200,
      output_tokens: 300,
      reasoning_tokens: 50,
      cost_micros: 4800,
      status: "ok",
      feature: "chat",
      model: "m1",
      key_source: "deployment",
    });
  });

  it("records a stream once it has finished", async () => {
    const model = meteredModel(mockModel(), meta(), { base: db });
    const result = streamText({ model, prompt: "x" });
    expect(await rows(ORG_A)).toHaveLength(0);
    await result.text;
    const all = await rows(ORG_A);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      cost_micros: 4800,
      status: "ok",
      input_tokens: 1200,
    });
  });

  it("records an error row when the provider throws", async () => {
    const doGenerate = vi.fn(async (): Promise<ReturnType<typeof answer>> => {
      throw new Error("boom");
    });
    const model = meteredModel(mockModel("m1", doGenerate), meta(), {
      base: db,
    });
    await expect(generateText({ model, prompt: "x" })).rejects.toThrow();
    const [row] = await rows(ORG_A);
    expect(row).toMatchObject({
      status: "error",
      input_tokens: 0,
      output_tokens: 0,
      cost_micros: 0,
    });
  });

  it("does not apply the budget to an org key", async () => {
    process.env.AI_MONTHLY_BUDGET_USD = "1";
    await seed(ORG_A, "deployment", 5_000_000);
    const model = meteredModel(mockModel(), meta("org"), { base: db });
    await generateText({ model, prompt: "x" });
    const all = await rows(ORG_A);
    expect(all).toHaveLength(2);
    expect(all.some((r) => r.cost_micros === 4800)).toBe(true);
  });

  it("allows a call one micro under the budget", async () => {
    process.env.AI_MONTHLY_BUDGET_USD = "1";
    await seed(ORG_A, "deployment", 999_999);
    const model = meteredModel(mockModel(), meta(), { base: db });
    await generateText({ model, prompt: "x" });
    expect(await rows(ORG_A)).toHaveLength(2);
  });

  it("refuses at the budget without calling the model", async () => {
    process.env.AI_MONTHLY_BUDGET_USD = "1";
    await seed(ORG_A, "deployment", 1_000_000);
    const doGenerate = vi.fn(async () => answer());
    const model = meteredModel(mockModel("m1", doGenerate), meta(), {
      base: db,
    });
    const err = await generateText({ model, prompt: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(AiBudgetExceededError);
    expect(doGenerate).not.toHaveBeenCalled();
    expect(await rows(ORG_A)).toHaveLength(1);
  });

  it("ignores spend from the previous UTC month", async () => {
    process.env.AI_MONTHLY_BUDGET_USD = "1";
    const now = new Date();
    await seed(
      ORG_A,
      "deployment",
      1_000_000,
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)),
    );
    const model = meteredModel(mockModel(), meta(), { base: db });
    await generateText({ model, prompt: "x" });
    expect(await rows(ORG_A)).toHaveLength(2);
  });

  it("ignores the spend of another organisation", async () => {
    process.env.AI_MONTHLY_BUDGET_USD = "1";
    await seed(ORG_B, "deployment", 1_000_000);
    const model = meteredModel(mockModel(), meta(), { base: db });
    await generateText({ model, prompt: "x" });
    expect(await rows(ORG_A)).toHaveLength(1);
  });

  it("refuses an unpriced deployment model when a budget is set", async () => {
    process.env.AI_MONTHLY_BUDGET_USD = "1";
    const doGenerate = vi.fn(async () => answer());
    const model = meteredModel(mockModel("m2", doGenerate), meta(), {
      base: db,
    });
    const err = await generateText({ model, prompt: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(AiConfigError);
    expect(doGenerate).not.toHaveBeenCalled();
  });

  it("allows any spend when no budget is set", async () => {
    await seed(ORG_A, "deployment", 10_000_000);
    const model = meteredModel(mockModel(), meta(), { base: db });
    await generateText({ model, prompt: "x" });
    expect(await rows(ORG_A)).toHaveLength(2);
  });

  describe("a demo organisation on the deployment key", () => {
    const demoMeta = (keySource: "deployment" | "org" = "deployment") => ({
      orgId: ORG_DEMO,
      feature: "chat" as const,
      keySource,
    });

    it("is refused without calling the model when no budget is set", async () => {
      const doGenerate = vi.fn(async () => answer());
      const model = meteredModel(mockModel("m1", doGenerate), demoMeta(), {
        base: db,
      });
      const err = await generateText({ model, prompt: "x" }).catch((e) => e);
      expect(findAiLimitError(err)).toBeInstanceOf(AiDemoUnavailableError);
      expect(doGenerate).not.toHaveBeenCalled();
    });

    it("is refused when streaming too", async () => {
      const model = meteredModel(mockModel(), demoMeta(), { base: db });
      let failure: unknown;
      const result = streamText({
        model,
        prompt: "x",
        onError: ({ error }) => {
          failure = error;
        },
      });
      await result.consumeStream();
      expect(findAiLimitError(failure)).toBeInstanceOf(AiDemoUnavailableError);
    });

    it("is allowed with a budget set", async () => {
      process.env.AI_MONTHLY_BUDGET_USD = "1";
      const model = meteredModel(mockModel(), demoMeta(), { base: db });
      await generateText({ model, prompt: "x" });
      expect(await rows(ORG_DEMO)).toHaveLength(1);
    });

    it("is allowed on an organisation's own key", async () => {
      const model = meteredModel(mockModel(), demoMeta("org"), { base: db });
      await generateText({ model, prompt: "x" });
      expect(await rows(ORG_DEMO)).toHaveLength(1);
    });
  });

  it("stores no prompt, answer or key", async () => {
    const result = await raw.execute(
      sql`select column_name from information_schema.columns where table_name = 'ai_usage'`,
    );
    const names = (result.rows as { column_name: string }[]).map(
      (r) => r.column_name,
    );
    expect(names).toContain("cost_micros");
    for (const name of names.filter((n) => n !== "key_source")) {
      expect(name).not.toMatch(/prompt|content|message|text|key|secret/);
    }
  });

  it("stores the thread id", async () => {
    const threadId = "33333333-3333-4333-8333-333333333333";
    const model = meteredModel(
      mockModel(),
      { ...meta(), threadId },
      { base: db },
    );
    await generateText({ model, prompt: "x" });
    const [row] = await rows(ORG_A);
    expect(row.thread_id).toBe(threadId);
  });

  it("records an aborted stream when the reader is stopped", async () => {
    let pulling = false;
    const stopped = new MockLanguageModelV4({
      provider: "test",
      modelId: "m1",
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: "text-start", id: "1" });
          },
          pull() {
            pulling = true;
            return new Promise((_, reject) =>
              abortSignal?.addEventListener("abort", () =>
                reject(
                  Object.assign(new Error("aborted"), { name: "AbortError" }),
                ),
              ),
            );
          },
        }),
      }),
    });
    const model = meteredModel(stopped, meta(), { base: db });
    const ctrl = new AbortController();
    const result = streamText({
      model,
      prompt: "x",
      abortSignal: ctrl.signal,
      onError: () => undefined,
    });
    void (async () => {
      for await (const part of result.fullStream) void part;
    })().catch(() => undefined);
    await vi.waitFor(() => expect(pulling).toBe(true));
    ctrl.abort();
    await vi.waitFor(async () => expect(await rows(ORG_A)).toHaveLength(1));
    const [row] = await rows(ORG_A);
    expect(row).toMatchObject({ status: "aborted", input_tokens: 1 });
  });

  describe("a stream that ends without a usage report", () => {
    /** Streams the given text, then waits until the call is aborted. */
    function stoppedAfter(text: string, startFails = false) {
      let pulling = false;
      const model = new MockLanguageModelV4({
        provider: "test",
        modelId: "m1",
        doStream: async ({ abortSignal }) => {
          if (startFails) throw new Error("refused");
          return {
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: "text-start", id: "1" });
                c.enqueue({ type: "text-delta", id: "1", delta: text });
              },
              pull() {
                pulling = true;
                return new Promise((_, reject) =>
                  abortSignal?.addEventListener("abort", () =>
                    reject(
                      Object.assign(new Error("aborted"), {
                        name: "AbortError",
                      }),
                    ),
                  ),
                );
              },
            }),
          };
        },
      });
      return { model, started: () => pulling };
    }

    async function stop(text: string, system = "Be brief.") {
      const { model, started } = stoppedAfter(text);
      const ctrl = new AbortController();
      const result = streamText({
        model: meteredModel(model, meta(), { base: db }),
        system,
        prompt: "Hello",
        abortSignal: ctrl.signal,
        onError: () => undefined,
      });
      void (async () => {
        for await (const part of result.fullStream) void part;
      })().catch(() => undefined);
      await vi.waitFor(() => expect(started()).toBe(true));
      ctrl.abort();
      await vi.waitFor(async () => expect(await rows(ORG_A)).toHaveLength(1));
      return (await rows(ORG_A))[0];
    }

    it("stores an estimate of the prompt and the text streamed so far", async () => {
      // 10 bytes of text: ceil(10 / 3) = 4 output tokens.
      const row = await stop("hello you!");
      expect(row).toMatchObject({ status: "aborted", output_tokens: 4 });
      // "Be brief." and "Hello" are 14 bytes: ceil(14 / 2) = 7 input tokens.
      expect(Number(row.input_tokens)).toBe(7);
      expect(Number(row.cost_micros)).toBeGreaterThan(0);
    });

    it("counts Greek text by its UTF-8 bytes", async () => {
      // 7 Greek letters are 14 bytes: ceil(14 / 3) = 5, where counting letters gives 3.
      const row = await stop("Γειασου");
      expect(row.output_tokens).toBe(5);
    });

    it("counts towards the budget", async () => {
      process.env.AI_MONTHLY_BUDGET_USD = "0.00001";
      await stop("hello you!");
      const model = meteredModel(mockModel(), meta(), { base: db });
      await expect(generateText({ model, prompt: "x" })).rejects.toBeInstanceOf(
        AiBudgetExceededError,
      );
    });

    it("stays 0 when the call fails before the stream starts", async () => {
      const { model } = stoppedAfter("", true);
      await expect(
        streamText({
          model: meteredModel(model, meta(), { base: db }),
          prompt: "Hello",
          onError: () => undefined,
        }).text,
      ).rejects.toThrow();
      const [row] = await rows(ORG_A);
      expect(row).toMatchObject({
        status: "error",
        input_tokens: 0,
        output_tokens: 0,
      });
    });
  });

  describe("a call whose usage totals are missing", () => {
    const none = (input?: number, output?: number) => ({
      inputTokens: {
        total: input,
        noCache: undefined,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: output, text: undefined, reasoning: undefined },
    });
    const finishReason = { unified: "stop" as const, raw: undefined };

    function streaming(usage: ReturnType<typeof none>, withError = false) {
      return new MockLanguageModelV4({
        provider: "test",
        modelId: "m1",
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start" as const, id: "1" },
              { type: "text-delta" as const, id: "1", delta: "hello you!" },
              { type: "text-end" as const, id: "1" },
              ...(withError
                ? [{ type: "error" as const, error: new Error("late") }]
                : []),
              { type: "finish" as const, finishReason, usage },
            ],
          }),
        }),
      });
    }

    async function run(model: ReturnType<typeof streaming>) {
      const result = streamText({
        model: meteredModel(model, meta(), { base: db }),
        prompt: "Hello",
        onError: () => undefined,
      });
      await result.consumeStream();
      return (await rows(ORG_A))[0];
    }

    it("estimates both totals when the endpoint reports none", async () => {
      const row = await run(streaming(none()));
      expect(row).toMatchObject({ status: "ok", output_tokens: 4 });
      expect(Number(row.input_tokens)).toBeGreaterThan(0);
      expect(Number(row.cost_micros)).toBeGreaterThan(0);
    });

    it("estimates after an error part too, and keeps the error status", async () => {
      const row = await run(streaming(none(), true));
      expect(row).toMatchObject({ status: "error", output_tokens: 4 });
      expect(Number(row.input_tokens)).toBeGreaterThan(0);
    });

    it("keeps a reported total and estimates only the missing one", async () => {
      const row = await run(streaming(none(500, undefined)));
      expect(row).toMatchObject({ input_tokens: 500, output_tokens: 4 });
    });

    it("keeps a reported 0", async () => {
      const row = await run(streaming(none(7, 0)));
      expect(row).toMatchObject({ input_tokens: 7, output_tokens: 0 });
    });

    it("estimates a generate call without usage from the prompt and the answer", async () => {
      const model = new MockLanguageModelV4({
        provider: "test",
        modelId: "m1",
        doGenerate: async () => ({ ...answer(), usage: none() }),
      });
      await generateText({
        model: meteredModel(model, meta(), { base: db }),
        prompt: "Hello",
      });
      const [row] = await rows(ORG_A);
      // "hi" is 2 bytes: 1 token out.
      expect(row).toMatchObject({ status: "ok", output_tokens: 1 });
      expect(Number(row.input_tokens)).toBeGreaterThan(0);
    });
  });

  describe("estimate edge cases", () => {
    const call = {
      prompt: [
        {
          role: "user" as const,
          content: [{ type: "text" as const, text: "x" }],
        },
      ],
    };
    const noUsage = {
      inputTokens: {
        total: undefined,
        noCache: undefined,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    };
    const finish = {
      type: "finish" as const,
      finishReason: { unified: "stop" as const, raw: undefined },
      usage: noUsage,
    };
    const drain = async (chunks: object[], cancel = false) => {
      const m = new MockLanguageModelV4({
        provider: "test",
        modelId: "m1",
        doStream: async () => ({
          stream: simulateReadableStream({ chunks: chunks as never }),
        }),
      });
      const { stream } = await meteredModel(m, meta(), { base: db }).doStream(
        call,
      );
      const reader = stream.getReader();
      if (cancel) await reader.cancel();
      else while (!(await reader.read()).done);
      return (await rows(ORG_A))[0];
    };
    const delta = {
      type: "tool-input-delta" as const,
      id: "t1",
      delta: '{"a":1}',
    };
    const toolCall = {
      type: "tool-call" as const,
      toolCallId: "t1",
      toolName: "x",
      input: '{"a":1}',
    };

    it("stores reported totals and 0 when the estimate throws (generate, stream, cancel)", async () => {
      estimateFails.on = true;
      const withUsage = { ...answer(), usage };
      const generated = new MockLanguageModelV4({
        provider: "test",
        modelId: "m1",
        doGenerate: async () => withUsage,
      });
      await meteredModel(generated, meta(), { base: db }).doGenerate(call);
      expect((await rows(ORG_A))[0]).toMatchObject({
        status: "ok",
        input_tokens: 1200,
        output_tokens: 300,
      });
      await asOwner(() => raw.execute(sql`delete from ai_usage`));
      const part = {
        type: "finish" as const,
        finishReason: finish.finishReason,
        usage: {
          ...noUsage,
          inputTokens: { ...noUsage.inputTokens, total: 500 },
        },
      };
      expect(await drain([part])).toMatchObject({
        status: "ok",
        input_tokens: 500,
        output_tokens: 0,
      });
      await asOwner(() => raw.execute(sql`delete from ai_usage`));
      expect(await drain([delta], true)).toMatchObject({
        status: "aborted",
        input_tokens: 0,
        output_tokens: 0,
      });
    });

    it("counts a streamed tool call once, by its deltas or by its final part", async () => {
      expect(await drain([delta, toolCall, finish])).toMatchObject({
        output_tokens: 3,
      });
      await asOwner(() => raw.execute(sql`delete from ai_usage`));
      expect(await drain([toolCall, finish])).toMatchObject({
        output_tokens: 3,
      });
    });

    it("counts the response schema of a structured call as prompt", async () => {
      const generated = new MockLanguageModelV4({
        provider: "test",
        modelId: "m1",
        doGenerate: async () => ({ ...answer(), usage: noUsage }),
      });
      const schema = { type: "object" as const, description: "x".repeat(300) };
      await meteredModel(generated, meta(), { base: db }).doGenerate({
        ...call,
        responseFormat: { type: "json", schema },
      });
      expect(
        Number((await rows(ORG_A))[0].input_tokens),
      ).toBeGreaterThanOrEqual(100);
    });

    it.each(["AbortError", "TimeoutError"])(
      "stores %s as aborted, with the input estimated for generate and 0 for another failure",
      async (name) => {
        const fails = (error: Error) =>
          new MockLanguageModelV4({
            provider: "test",
            modelId: "m1",
            doGenerate: async () => {
              throw error;
            },
          });
        const run = (error: Error) =>
          meteredModel(fails(error), meta(), { base: db })
            .doGenerate(call)
            .then(undefined, () => undefined);
        await run(Object.assign(new Error("stop"), { name }));
        expect((await rows(ORG_A))[0]).toMatchObject({
          status: "aborted",
          output_tokens: 0,
        });
        expect(Number((await rows(ORG_A))[0].input_tokens)).toBeGreaterThan(0);
        await asOwner(() => raw.execute(sql`delete from ai_usage`));
        await run(new Error("boom"));
        expect((await rows(ORG_A))[0]).toMatchObject({
          status: "error",
          input_tokens: 0,
        });
      },
    );
  });
});

describe("failures the AI SDK wraps or reports differently", () => {
  const openAiAt = (fetch: typeof globalThis.fetch) =>
    createOpenAI({ apiKey: "k", baseURL: "http://ai.test/v1", fetch }).chat(
      "m1",
    );
  const tooMany = () =>
    new Response("{}", { status: 429, headers: { "retry-after-ms": "1" } });

  it("finds a budget error inside the SDK's retry error", async () => {
    process.env.AI_MONTHLY_BUDGET_USD = "0.01";
    // The first try fails with a 429; meanwhile another call uses the budget up.
    const fetch = vi.fn(async () => {
      await seed(ORG_A, "deployment", 20_000);
      return tooMany();
    });
    const model = meteredModel(openAiAt(fetch), meta(), { base: db });
    const error = await generateText({
      model,
      prompt: "x",
      maxRetries: 2,
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(error).not.toBeInstanceOf(AiBudgetExceededError);
    expect(findAiLimitError(error)).toBeInstanceOf(AiBudgetExceededError);
  });

  it("finds a limit error in a cause, and nothing in other errors", () => {
    expect(
      findAiLimitError(new Error("x", { cause: new AiConfigError() })),
    ).toBeInstanceOf(AiConfigError);
    expect(findAiLimitError(new Error("x"))).toBeUndefined();
    expect(findAiLimitError("x")).toBeUndefined();
    const loop = new Error("loop");
    loop.cause = loop;
    expect(findAiLimitError(loop)).toBeUndefined();
  });

  it("stores a timed-out call of an endpoint that hangs after its headers as aborted", async () => {
    const fetch = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new TypeError("terminated")),
          ),
        ),
    );
    const model = meteredModel(openAiAt(fetch), meta(), { base: db });
    await expect(
      generateText({
        model,
        prompt: "hello there",
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(50),
      }),
    ).rejects.toThrow();
    const [row] = await rows(ORG_A);
    expect(row).toMatchObject({ status: "aborted", output_tokens: 0 });
    expect(Number(row.input_tokens)).toBeGreaterThan(0);
  });

  it("stores a stream stopped before it started as aborted, with the estimate", async () => {
    const ctrl = new AbortController();
    const model = meteredModel(
      new MockLanguageModelV4({
        provider: "test",
        modelId: "m1",
        doStream: async () => {
          ctrl.abort(new Error("user left"));
          throw new Error("socket closed");
        },
      }),
      meta(),
      { base: db },
    );
    const result = streamText({
      model,
      prompt: "hello there",
      maxRetries: 0,
      abortSignal: ctrl.signal,
      onError: () => undefined,
    });
    await result.consumeStream();
    expect(await rows(ORG_A)).toHaveLength(1);
    const [row] = await rows(ORG_A);
    expect(row).toMatchObject({ status: "aborted" });
    expect(Number(row.input_tokens)).toBeGreaterThan(0);
  });

  it.each([
    { error: true, finish: true, fired: true, status: "aborted" },
    { error: true, finish: true, fired: false, status: "error" },
    { error: false, finish: true, fired: true, status: "ok" },
    { error: true, finish: false, fired: true, status: "aborted" },
    { error: true, finish: false, fired: false, status: "error" },
    { error: false, finish: false, fired: false, status: "aborted" },
  ])(
    "stores a stream as $status (error part $error, finish part $finish, signal fired $fired)",
    async ({ error, finish, fired, status }) => {
      const chunks = [
        { type: "text-start" as const, id: "1" },
        ...(error ? [{ type: "error" as const, error: new Error("cut") }] : []),
        ...(finish
          ? [
              {
                type: "finish" as const,
                finishReason: { unified: "stop" as const, raw: undefined },
                usage,
              },
            ]
          : []),
      ];
      const model = meteredModel(
        new MockLanguageModelV4({
          provider: "test",
          modelId: "m1",
          doStream: async () => ({
            stream: simulateReadableStream({ chunks }),
          }),
        }),
        meta(),
        { base: db },
      );
      const ctrl = new AbortController();
      if (fired) ctrl.abort();
      const { stream } = await model.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        abortSignal: ctrl.signal,
      });
      const reader = stream.getReader();
      while (!(await reader.read()).done);
      const all = await rows(ORG_A);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ status });
      // A reported usage wins over the estimate.
      if (finish) expect(all[0]).toMatchObject({ input_tokens: 1200 });
    },
  );

  it("keeps a failure before the start at 0 when nothing was aborted", async () => {
    const model = meteredModel(
      new MockLanguageModelV4({
        provider: "test",
        modelId: "m1",
        doStream: async () => {
          throw new Error("socket closed");
        },
      }),
      meta(),
      { base: db },
    );
    await streamText({
      model,
      prompt: "hello there",
      maxRetries: 0,
      onError: () => undefined,
    }).consumeStream();
    const all = await rows(ORG_A);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: "error", input_tokens: 0 });
  });

  it("charges the same fixed input for a small and a large file when the call is aborted", async () => {
    const run = async (file: Uint8Array | null) => {
      const ctrl = new AbortController();
      ctrl.abort();
      const model = meteredModel(
        new MockLanguageModelV4({
          provider: "test",
          modelId: "m1",
          doGenerate: async () => {
            throw new Error("gone");
          },
        }),
        meta(),
        { base: db },
      );
      const content: (
        | { type: "text"; text: string }
        | {
            type: "file";
            data: Uint8Array;
            mediaType: string;
          }
      )[] = [{ type: "text", text: "read this" }];
      if (file)
        content.push({ type: "file", data: file, mediaType: "image/png" });
      await generateText({
        model,
        maxRetries: 0,
        abortSignal: ctrl.signal,
        messages: [{ role: "user", content }],
      }).catch(() => undefined);
      const [row] = await rows(ORG_A);
      await asOwner(() => raw.execute(sql`delete from ai_usage`));
      return Number(row.input_tokens);
    };
    const textOnly = await run(null);
    const small = await run(new Uint8Array(10));
    const large = await run(new Uint8Array(500_000));
    expect(small).toBe(large);
    expect(small).toBe(textOnly + FILE_PART_TOKENS);
  });

  it("lets a reported total win over the file charge", async () => {
    const model = meteredModel(mockModel(), meta(), { base: db });
    await generateText({
      model,
      messages: [
        {
          role: "user",
          content: [
            { type: "file", data: new Uint8Array(10), mediaType: "image/png" },
          ],
        },
      ],
    });
    expect((await rows(ORG_A))[0]).toMatchObject({ input_tokens: 1200 });
  });
});
