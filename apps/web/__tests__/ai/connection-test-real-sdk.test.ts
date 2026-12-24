import { beforeEach, describe, expect, it, vi } from "vitest";

// The probe runs through the real `generateText`, the real provider factory
// and each maker's real package. Only the network is fake, so the answers are
// the ones the installed SDK really produces for each provider's reply.

const { fakeFetch, requests, logCalls, inFlight } = vi.hoisted(() => ({
  fakeFetch: vi.fn(),
  requests: [] as {
    url: string;
    body: Record<string, unknown>;
    auth: string;
  }[],
  logCalls: [] as unknown[][],
  inFlight: { now: 0, max: 0 },
}));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/ai/pinned-fetch", () => ({
  createPinnedFetch: () => fakeFetch,
}));
vi.mock("@/lib/ai-usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai-usage")>()),
  meteredModel: (model: unknown) => model,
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

import { runAiConnectionTest } from "@/lib/ai";
import type { AiTestTarget } from "@/lib/ai/connection-test";

const KEY = "sk-secret-4242";
const COMPAT = "https://llm.example.com/v1";
const ANTHROPIC = "https://api.anthropic.com/v1";
const OPENAI = "https://api.openai.com/v1";
const GOOGLE = "https://generativelanguage.googleapis.com/v1beta";
const OPENROUTER = undefined;

function target(baseUrl: string | undefined, chatModel = "m-chat") {
  return {
    apiKey: KEY,
    keySource: "org",
    ...(baseUrl ? { baseUrl } : {}),
    chatModel,
    extractionModel: null,
  } satisfies AiTestTarget;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** One compatible-endpoint completion. */
const completion = (finish: string, toolCall = false) =>
  json(200, {
    id: "c1",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [
      {
        index: 0,
        finish_reason: finish,
        message: {
          role: "assistant",
          content: toolCall ? null : "hello",
          ...(toolCall
            ? {
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: {
                      name: "record_greeting",
                      arguments: '{"greeting":"hello"}',
                    },
                  },
                ],
              }
            : {}),
        },
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  });

/** One Anthropic message. */
const message = (stop: string, toolUse = false) =>
  json(200, {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    stop_reason: stop,
    stop_sequence: null,
    content: toolUse
      ? [
          {
            type: "tool_use",
            id: "tu_1",
            name: "record_greeting",
            input: { greeting: "hello" },
          },
        ]
      : [{ type: "text", text: "hello" }],
    usage: { input_tokens: 5, output_tokens: 5 },
  });

/** The chat model's answer, with the fake network replying `reply`. */
async function chatOutcome(baseUrl: string | undefined, reply: () => Response) {
  fakeFetch.mockImplementation(async () => reply());
  const run = await runAiConnectionTest("org-1", target(baseUrl));
  return run.chat;
}

beforeEach(() => {
  fakeFetch.mockReset();
  requests.length = 0;
  logCalls.length = 0;
  inFlight.now = 0;
  inFlight.max = 0;
  fakeFetch.mockImplementation(async (url: string, init: RequestInit) => {
    requests.push({
      url,
      body: JSON.parse(String(init.body)),
      auth: new Headers(init.headers).get("authorization") ?? "",
    });
    return completion("stop", true);
  });
});

describe("a model that does not call the required tool (G-1)", () => {
  it.each([
    [
      "a compatible endpoint answering with text",
      COMPAT,
      () => completion("stop"),
    ],
    [
      "a compatible endpoint stopping on a filter",
      COMPAT,
      () => completion("content_filter"),
    ],
    [
      "Anthropic ending its turn with text",
      ANTHROPIC,
      () => message("end_turn"),
    ],
  ])("says no_tools for %s", async (_name, url, reply) => {
    expect(await chatOutcome(url, reply)).toEqual({
      ok: false,
      code: "no_tools",
    });
  });

  it("does not blame the model when the reply was cut at the output limit", async () => {
    expect(await chatOutcome(COMPAT, () => completion("length"))).toEqual({
      ok: false,
      code: "output_limit",
    });
    expect(await chatOutcome(ANTHROPIC, () => message("max_tokens"))).toEqual({
      ok: false,
      code: "output_limit",
    });
  });

  it("passes when the model calls the tool", async () => {
    expect(
      await chatOutcome(COMPAT, () => completion("tool_calls", true)),
    ).toEqual({ ok: true });
    expect(
      await chatOutcome(ANTHROPIC, () => message("tool_use", true)),
    ).toEqual({ ok: true });
  });

  it("allows about 2,000 output tokens, so a model that thinks first can reach the tool", async () => {
    await runAiConnectionTest("org-1", target(COMPAT));
    const limit =
      requests[0].body.max_completion_tokens ?? requests[0].body.max_tokens;
    expect(limit).toBe(2000);
  });
});

describe("the provider's own error words (G-3)", () => {
  const openrouterError = (code: number, text: string) =>
    json(code, { error: { code, message: text } });
  const openaiError = (status: number, code: string, text: string) =>
    json(status, {
      error: { message: text, type: "invalid_request_error", code },
    });
  const anthropicError = (status: number, type: string, text: string) =>
    json(status, { type: "error", error: { type, message: text } });
  const googleError = (code: number, state: string, text: string) =>
    json(code, { error: { code, message: text, status: state } });

  it.each([
    // OpenRouter: the "tool use" wording is not in its public docs.
    [
      "OpenRouter 404 about tool use",
      OPENROUTER,
      () => openrouterError(404, "No endpoints found that support tool use."),
      "no_tools",
    ],
    [
      "OpenRouter 404 for an unknown model",
      OPENROUTER,
      () => openrouterError(404, "No endpoints found for foo/bar."),
      "model_unknown",
    ],
    [
      "OpenRouter 402",
      OPENROUTER,
      () =>
        openrouterError(
          402,
          "Insufficient credits. Add more using https://openrouter.ai/credits",
        ),
      "no_credit",
    ],
    [
      "OpenRouter 429",
      OPENROUTER,
      () => openrouterError(429, "Rate limit exceeded"),
      "provider_rate_limited",
    ],
    [
      "OpenRouter 400 for max_tokens",
      OPENROUTER,
      () => openrouterError(400, "max_tokens is not supported for this model"),
      "bad_response",
    ],
    [
      "a refused tool_choice",
      COMPAT,
      () =>
        openaiError(
          400,
          "invalid_request",
          "tool_choice 'required' is not supported",
        ),
      "bad_response",
    ],
    [
      "OpenAI 401",
      OPENAI,
      () => openaiError(401, "invalid_api_key", "Incorrect API key provided."),
      "auth_failed",
    ],
    [
      "OpenAI 403 without model access",
      OPENAI,
      () =>
        openaiError(
          403,
          "model_not_found",
          "Project `proj_x` does not have access to model `gpt-x`",
        ),
      "model_unknown",
    ],
    [
      "OpenAI 404 model_not_found",
      OPENAI,
      () =>
        openaiError(
          404,
          "model_not_found",
          "The model `gpt-x` does not exist or you do not have access to it.",
        ),
      "model_unknown",
    ],
    [
      "OpenAI 429 insufficient_quota",
      OPENAI,
      () =>
        openaiError(
          429,
          "insufficient_quota",
          "You exceeded your current quota.",
        ),
      "no_credit",
    ],
    [
      "OpenAI 429 rate limit",
      OPENAI,
      () =>
        openaiError(
          429,
          "rate_limit_exceeded",
          "Rate limit reached for gpt-x.",
        ),
      "provider_rate_limited",
    ],
    [
      "a compatible endpoint 403",
      COMPAT,
      () => openaiError(403, "forbidden", "Forbidden"),
      "auth_failed",
    ],
    [
      "a compatible endpoint 404 for the path",
      COMPAT,
      () => json(404, { detail: "Not Found" }),
      "bad_response",
    ],
    [
      "Anthropic 401",
      ANTHROPIC,
      () => anthropicError(401, "authentication_error", "invalid x-api-key"),
      "auth_failed",
    ],
    [
      "Anthropic 402",
      ANTHROPIC,
      () => anthropicError(402, "billing_error", "Billing problem."),
      "no_credit",
    ],
    [
      "Anthropic 404",
      ANTHROPIC,
      () => anthropicError(404, "not_found_error", "model: m-chat"),
      "model_unknown",
    ],
    [
      "Anthropic 429",
      ANTHROPIC,
      () => anthropicError(429, "rate_limit_error", "Rate limited"),
      "provider_rate_limited",
    ],
    [
      "Google 400 for a bad key",
      GOOGLE,
      () =>
        googleError(
          400,
          "INVALID_ARGUMENT",
          "API key not valid. Please pass a valid API key.",
        ),
      "auth_failed",
    ],
    [
      "Google 404",
      GOOGLE,
      () =>
        googleError(
          404,
          "NOT_FOUND",
          "models/m-chat is not found for API version v1beta",
        ),
      "model_unknown",
    ],
    [
      "Google 429",
      GOOGLE,
      () => googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for metric"),
      "provider_rate_limited",
    ],
  ])("%s", async (_name, url, reply, code) => {
    expect(await chatOutcome(url, reply)).toEqual({ ok: false, code });
  });

  it("asks once: a rate-limited answer is not retried and billed again", async () => {
    await chatOutcome(OPENAI, () =>
      json(429, { error: { message: "slow", code: "rate_limit_exceeded" } }),
    );
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it("never lets the key or the provider's text into the answer or the logs", async () => {
    const run = await chatOutcome(OPENAI, () =>
      json(401, {
        error: { message: `Incorrect API key ${KEY}`, code: "invalid_api_key" },
      }),
    );
    const seen = JSON.stringify([run, logCalls]);
    expect(seen).not.toContain(KEY);
    expect(seen).not.toContain("Incorrect API key");
  });
});

describe("both models in one test (G-4)", () => {
  it("starts the chat and extraction requests together", async () => {
    fakeFetch.mockImplementation(async () => {
      inFlight.now++;
      inFlight.max = Math.max(inFlight.max, inFlight.now);
      // Yield until the other request has started too (or give up).
      for (let turn = 0; turn < 50 && inFlight.now < 2; turn++) {
        await new Promise((r) => setImmediate(r));
      }
      inFlight.now--;
      return completion("stop", true);
    });
    const run = await runAiConnectionTest("org-1", {
      ...target(COMPAT),
      extractionModel: "m-extract",
    });
    expect(inFlight.max).toBe(2);
    expect(run.chat).toEqual({ ok: true });
    expect(run.extraction).toEqual({ ok: true });
  });
});
