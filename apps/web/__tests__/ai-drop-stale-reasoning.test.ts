import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { dropStaleReasoning } from "@/lib/ai/drop-stale-reasoning";

const msg = (
  id: string,
  role: "user" | "assistant",
  parts: unknown[],
): UIMessage => ({
  id,
  role,
  parts: parts as never,
});

const reasoning = {
  type: "reasoning",
  text: "thinking",
  state: "done",
  providerMetadata: {
    openai: { itemId: "rs_1", reasoningEncryptedContent: "blob" },
  },
};

const text = { type: "text", text: "Hi" };

const tool = {
  type: "tool-getTotal",
  toolCallId: "c1",
  state: "output-available",
  input: {},
  output: { total: 1 },
};

describe("dropStaleReasoning", () => {
  it("removes reasoning from messages before the last user message and keeps text and tool parts", () => {
    const messages = [
      msg("u1", "user", [text]),
      msg("a1", "assistant", [reasoning, tool, text]),
      msg("u2", "user", [text]),
    ];

    const result = dropStaleReasoning(messages);

    expect(result).toHaveLength(3);
    expect(result[0]).toBe(messages[0]);
    expect(result[2]).toBe(messages[2]);
    expect(result[1]!.parts).toEqual([tool, text]);
  });

  it("keeps the reasoning of the turn in progress", () => {
    const messages = [
      msg("u1", "user", [text]),
      msg("a1", "assistant", [
        reasoning,
        { ...tool, state: "approval-responded" },
      ]),
    ];

    expect(dropStaleReasoning(messages)).toEqual(messages);
  });

  it("keeps the reasoning of a tool turn after the last user message", () => {
    const messages = [
      msg("u1", "user", [text]),
      msg("a1", "assistant", [reasoning, tool]),
      msg("a2", "assistant", [reasoning, { ...tool, toolCallId: "c2" }]),
      msg("a3", "assistant", [reasoning, text]),
    ];

    expect(dropStaleReasoning(messages)).toEqual(messages);
  });

  it("returns the same message objects when nothing is dropped", () => {
    const messages = [
      msg("u1", "user", [text]),
      msg("a1", "assistant", [text]),
    ];

    const result = dropStaleReasoning(messages);

    expect(result[0]).toBe(messages[0]);
    expect(result[1]).toBe(messages[1]);
  });

  it("does not change the input array", () => {
    const messages = [
      msg("u1", "user", [text]),
      msg("a1", "assistant", [reasoning, tool, text]),
      msg("u2", "user", [text]),
    ];
    const before = JSON.stringify(messages);

    dropStaleReasoning(messages);

    expect(JSON.stringify(messages)).toBe(before);
  });

  it("keeps everything when there is no user message", () => {
    const messages = [
      msg("a1", "assistant", [reasoning, tool, text]),
      msg("a2", "assistant", [reasoning, text]),
    ];

    expect(dropStaleReasoning(messages)).toEqual(messages);
  });
});
