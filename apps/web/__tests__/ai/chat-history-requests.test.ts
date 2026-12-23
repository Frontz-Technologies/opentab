import { afterEach, describe, expect, it, vi } from "vitest";
import { generateText, isStepCount, tool, type ModelMessage } from "ai";
import { z } from "zod";

const { pinnedFetch } = vi.hoisted(() => ({ pinnedFetch: vi.fn() }));

vi.mock("@/lib/ai/pinned-fetch", () => ({
  createPinnedFetch: () => pinnedFetch,
}));

import { chatProviderOptions, createAiProvider } from "@/lib/ai/provider";

const TOOL_REPLY = "The total is 5.";

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

/** A scripted upstream: first a tool call, then text, then text again. */
function upstream(baseUrl: string | undefined) {
  const bodies: string[] = [];
  let call = 0;
  const fake = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(String(init?.body));
    call += 1;
    const created = {
      created_at: 1,
      model: "m",
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    if (baseUrl) {
      const message =
        call === 1
          ? {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "getTotal", arguments: "{}" },
                },
              ],
            }
          : { role: "assistant", content: TOOL_REPLY };
      return json({
        id: `chatcmpl-${call}`,
        ...created,
        choices: [{ index: 0, message, finish_reason: "stop" }],
      });
    }
    const output =
      call === 1
        ? [
            {
              type: "function_call",
              id: "fc_1",
              call_id: "call_1",
              name: "getTotal",
              arguments: "{}",
            },
          ]
        : [
            {
              type: "message",
              id: `msg_${call}`,
              role: "assistant",
              content: [
                { type: "output_text", text: TOOL_REPLY, annotations: [] },
              ],
            },
          ];
    return json({ id: `resp_${call}`, ...created, output });
  });
  return { fake, bodies };
}

async function runTwoTurns(baseUrl: string | undefined) {
  const { fake, bodies } = upstream(baseUrl);
  if (baseUrl) pinnedFetch.mockImplementation(fake);
  else vi.stubGlobal("fetch", fake);

  const model = createAiProvider("key", "gpt-test", baseUrl, {
    orgId: "o",
    feature: "chat",
    keySource: "org",
  });
  const tools = {
    getTotal: tool({
      description: "Total",
      inputSchema: z.object({}),
      execute: async () => ({ total: 5 }),
    }),
  };
  const turn = (messages: ModelMessage[]) =>
    generateText({
      model,
      messages,
      tools,
      stopWhen: isStepCount(5),
      providerOptions: chatProviderOptions(baseUrl),
    });

  const first: ModelMessage[] = [{ role: "user", content: "Total?" }];
  const one = await turn(first);
  await turn([
    ...first,
    ...one.steps.flatMap((step) => step.response.messages),
    { role: "user", content: "And again?" },
  ]);
  return bodies;
}

describe.each([
  ["the default provider", undefined],
  ["a custom base URL", "https://llm.example.com/v1"],
])("chat history sent to %s", (_name, baseUrl) => {
  afterEach(() => {
    vi.unstubAllGlobals();
    pinnedFetch.mockReset();
  });

  it("sends earlier replies and tool results in full, never by reference", async () => {
    const bodies = await runTwoTurns(baseUrl);

    // Turn 1 takes two requests (tool call, then text); turn 2 takes one.
    expect(bodies).toHaveLength(3);
    for (const body of bodies.slice(1)) {
      expect(body).not.toContain("item_reference");
      expect(body).toMatch(/total\\?":5/);
    }
    expect(bodies[2]).toContain(TOOL_REPLY);
    if (!baseUrl) {
      expect(bodies[2]).toContain('"store":false');
    } else {
      expect(bodies[2]).not.toContain('"store"');
    }
  });
});

describe("chatProviderOptions", () => {
  it("turns storage off only for the default provider", () => {
    expect(chatProviderOptions()).toEqual({ openai: { store: false } });
    expect(chatProviderOptions("https://llm.example.com/v1")).toBeUndefined();
  });
});
