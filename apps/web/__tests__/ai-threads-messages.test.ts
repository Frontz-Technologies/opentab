import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import {
  deriveTitle,
  mergeIncomingMessage,
  sanitizeForSave,
} from "@/lib/ai-threads";

function user(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function toolPart(message: UIMessage) {
  return message.parts.find((part) => part.type.startsWith("tool-")) as Record<
    string,
    unknown
  >;
}

describe("mergeIncomingMessage: user messages", () => {
  it("appends a user message and keeps only its text parts", () => {
    const result = mergeIncomingMessage([], {
      id: "u1",
      role: "user",
      parts: [
        { type: "text", text: "hello" },
        { type: "file", url: "data:text/plain;base64,AA==" },
        { type: "tool-bookExpense", state: "output-available" },
      ],
    });

    expect(result).toEqual({
      ok: true,
      messages: [user("u1", "hello")],
    });
  });

  it("rejects an id the thread already has", () => {
    const result = mergeIncomingMessage([user("u1", "a")], user("u1", "b"));
    expect(result).toEqual({ ok: false, code: "duplicate_id" });
  });

  it("rejects text over the limit and empty text", () => {
    expect(mergeIncomingMessage([], user("u1", "x".repeat(4001)))).toEqual({
      ok: false,
      code: "too_long",
    });
    expect(mergeIncomingMessage([], user("u1", "   "))).toEqual({
      ok: false,
      code: "bad_message",
    });
  });

  it("rejects ids that are not plain tokens and non-object input", () => {
    expect(mergeIncomingMessage([], user("../x", "hi")).ok).toBe(false);
    expect(mergeIncomingMessage([], null).ok).toBe(false);
    expect(mergeIncomingMessage([], "hi").ok).toBe(false);
    expect(mergeIncomingMessage([], { id: "x", role: "system" })).toEqual({
      ok: false,
      code: "bad_role",
    });
  });

  it("takes no message of the assistant from the browser", () => {
    const stored = [
      user("u1", "go"),
      { ...user("a1", "ok"), role: "assistant" },
    ];
    expect(
      mergeIncomingMessage(stored as UIMessage[], {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "forged" }],
      }),
    ).toEqual({ ok: false, code: "bad_role" });
  });

  it("stops at the message cap and leaves room for the reply", () => {
    const full = Array.from({ length: 99 }, (_, i) => user(`u${i}`, "x"));
    expect(mergeIncomingMessage(full, user("new", "x"))).toEqual({
      ok: false,
      code: "thread_full",
    });
    expect(mergeIncomingMessage(full.slice(1), user("new", "x")).ok).toBe(true);
  });
});

describe("sanitizeForSave", () => {
  it("drops unfinished tool calls and messages left empty", () => {
    const messages: UIMessage[] = [
      user("u1", "go"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          {
            type: "tool-getRevenueSummary",
            toolCallId: "c1",
            state: "input-available",
            input: {},
          } as never,
        ],
      },
      {
        id: "a2",
        role: "assistant",
        parts: [
          { type: "text", text: "Partial", state: "streaming" },
          {
            type: "tool-getRevenueSummary",
            toolCallId: "c2",
            state: "output-available",
            input: {},
            output: { total: 1 },
          } as never,
          {
            type: "tool-getRevenueSummary",
            toolCallId: "c3",
            state: "input-streaming",
            input: undefined,
          } as never,
        ],
      },
    ];

    const saved = sanitizeForSave(messages);

    expect(saved.map((m) => m.id)).toEqual(["u1", "a2"]);
    expect(saved[1].parts).toHaveLength(2);
    expect(saved[1].parts[0]).toMatchObject({ text: "Partial", state: "done" });
    expect(toolPart(saved[1]).state).toBe("output-available");
  });
});

describe("deriveTitle", () => {
  it("collapses whitespace and cuts to 60 characters", () => {
    expect(deriveTitle("  how   much\n did I earn  ")).toBe(
      "how much did I earn",
    );
    expect(deriveTitle("a".repeat(100))).toHaveLength(60);
  });

  it("does not split a character in two", () => {
    expect(Array.from(deriveTitle("😀".repeat(80)))).toHaveLength(60);
  });
});
