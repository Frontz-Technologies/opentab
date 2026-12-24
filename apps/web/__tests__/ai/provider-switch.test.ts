import { describe, expect, it, vi } from "vitest";
import { generateText, tool, type ModelMessage } from "ai";
import { z } from "zod";

const { pinnedFetch } = vi.hoisted(() => ({ pinnedFetch: vi.fn() }));

vi.mock("@/lib/ai/pinned-fetch", () => ({
  createPinnedFetch: () => pinnedFetch,
}));

import { createAiProvider } from "@/lib/ai/provider";

const USAGE = { orgId: "o", feature: "chat", keySource: "org" } as const;
const OPENAI_ID = "call_Zx81QpLm3Nw0aBcDeFgHiJkL";
const ROUTER_ID = "toolu_01A09q90qw90lq917835lq9";

function history(id: string): ModelMessage[] {
  return [
    { role: "user", content: "Total?" },
    {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: id, toolName: "getTotal", input: {} },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: id,
          toolName: "getTotal",
          output: { type: "json", value: { total: 5 } },
        },
      ],
    },
    { role: "user", content: "And again?" },
  ];
}

async function sentBody(baseUrl: string | undefined, id: string) {
  let sent = "";
  pinnedFetch.mockImplementation(async (_url: unknown, init?: RequestInit) => {
    sent = String(init?.body);
    return new Response("{}", { status: 500 });
  });
  await generateText({
    model: createAiProvider("k", "m", baseUrl, USAGE),
    messages: history(id),
    tools: {
      getTotal: tool({
        description: "Total",
        inputSchema: z.object({}),
        execute: async () => ({ total: 5 }),
      }),
    },
    maxRetries: 0,
  }).catch(() => undefined);
  return sent;
}

describe("a chat that moves to another provider", () => {
  it.each([
    ["Anthropic", "https://api.anthropic.com/v1", OPENAI_ID],
    ["Anthropic", "https://api.anthropic.com/v1", ROUTER_ID],
    ["OpenAI", "https://api.openai.com/v1", ROUTER_ID],
    ["OpenRouter", undefined, ROUTER_ID],
  ])(
    "keeps the tool call and its result together on %s (%#)",
    async (_n, url, id) => {
      const body = await sentBody(url, id);

      expect(body.split(id)).toHaveLength(3);
      if (url?.includes("anthropic")) {
        expect(id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      }
    },
  );

  it("sends Google the call and its result without ids", async () => {
    const body = JSON.parse(
      await sentBody(
        "https://generativelanguage.googleapis.com/v1beta",
        OPENAI_ID,
      ),
    );

    const parts = body.contents.flatMap((c: { parts: object[] }) => c.parts);
    expect(parts).toContainEqual(
      expect.objectContaining({ functionCall: expect.anything() }),
    );
    expect(parts).toContainEqual(
      expect.objectContaining({ functionResponse: expect.anything() }),
    );
  });
});
