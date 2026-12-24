import { afterEach, describe, expect, it, vi } from "vitest";
import { convertToModelMessages, generateText, type UIMessage } from "ai";
import { dropStaleReasoning } from "@/lib/ai/drop-stale-reasoning";

const { pinnedFetch } = vi.hoisted(() => ({ pinnedFetch: vi.fn() }));

vi.mock("@/lib/ai/pinned-fetch", () => ({
  createPinnedFetch: () => pinnedFetch,
}));

import { createAiProvider } from "@/lib/ai/provider";

const USAGE = { orgId: "o", feature: "chat", keySource: "org" } as const;
const OPENAI = "https://api.openai.com/v1";

function reasoning(providerMetadata: Record<string, unknown>) {
  return {
    type: "reasoning",
    text: "SECRET-THOUGHTS",
    state: "done",
    providerMetadata,
  };
}

/** A saved thread: one finished turn, then the user's next question. */
function savedThread(parts: unknown[]): UIMessage[] {
  const text = { type: "text", text: "Done." };
  return [
    { id: "u1", role: "user", parts: [{ type: "text", text: "Total?" }] },
    { id: "a1", role: "assistant", parts: [...parts, text] as never },
    { id: "u2", role: "user", parts: [{ type: "text", text: "And now?" }] },
  ];
}

async function sentToOpenAi(history: UIMessage[]) {
  let sent = "";
  pinnedFetch.mockImplementation(async (_url: unknown, init?: RequestInit) => {
    sent = String(init?.body);
    return new Response("{}", { status: 500 });
  });
  const messages = await convertToModelMessages(dropStaleReasoning(history));
  await generateText({
    model: createAiProvider("k", "m", OPENAI, USAGE),
    messages,
    maxRetries: 0,
  }).catch(() => undefined);
  return sent;
}

describe("a saved thread that moves to OpenAI", () => {
  afterEach(() => {
    pinnedFetch.mockReset();
    vi.restoreAllMocks();
  });

  it.each([
    [
      "OpenRouter",
      reasoning({
        openai: { itemId: "rs_FOREIGN", reasoningEncryptedContent: "FOREIGN" },
      }),
    ],
    ["Anthropic", reasoning({ anthropic: { signature: "FOREIGN" } })],
  ])("sends no reasoning from %s and prints none", async (_name, part) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const body = await sentToOpenAi(savedThread([part]));

    expect(body).not.toContain("FOREIGN");
    expect(body).not.toContain("rs_FOREIGN");
    expect(body).not.toContain("SECRET-THOUGHTS");
    expect(
      JSON.stringify([...warn.mock.calls, ...log.mock.calls]),
    ).not.toContain("SECRET-THOUGHTS");
  });

  it("keeps the reasoning of a tool turn in progress", async () => {
    const history: UIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Total?" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          reasoning({
            openai: { itemId: "rs_1", reasoningEncryptedContent: "KEPT-BLOB" },
          }),
          {
            type: "tool-getTotal",
            toolCallId: "call_1",
            state: "output-available",
            input: {},
            output: { total: 5 },
          },
        ] as never,
      },
    ];

    const body = await sentToOpenAi(history);

    expect(body).toContain("KEPT-BLOB");
  });
});
