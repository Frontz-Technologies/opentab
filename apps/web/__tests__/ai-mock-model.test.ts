import { describe, expect, it } from "vitest";
import { streamText } from "ai";
import { createMockChatModel } from "@/lib/ai/mock-model";
import {
  MOCK_SLOW_DELTAS,
  buildMockScript,
  getLastUserText,
  pickMockScriptKind,
} from "@/lib/ai/mock-model-scripts";

type Prompt = Parameters<typeof pickMockScriptKind>[0];

const userPrompt = (text: string): Prompt => [
  { role: "user", content: [{ type: "text", text }] },
];

describe("mock chat model scripts", () => {
  it("reads the text of the last user message", () => {
    const prompt: Prompt = [
      { role: "user", content: [{ type: "text", text: "first" }] },
      { role: "assistant", content: [{ type: "text", text: "reply" }] },
      { role: "user", content: [{ type: "text", text: "second" }] },
    ];
    expect(getLastUserText(prompt)).toBe("second");
  });

  it.each([
    ["hello", "default"],
    ["[e2e:slow] go", "slow"],
    ["[e2e:error] go", "error"],
    ["[e2e:expense] go", "expense"],
  ])("picks the script for %j", (text, kind) => {
    expect(pickMockScriptKind(userPrompt(text))).toBe(kind);
  });

  it("answers after a tool result with the after-tool script", () => {
    const prompt: Prompt = [
      ...userPrompt("[e2e:expense] go"),
      { role: "tool", content: [] },
    ];
    expect(pickMockScriptKind(prompt)).toBe("after-tool");
  });

  it("streams the slow script as one text delta per word", () => {
    const deltas = buildMockScript("slow").filter(
      (chunk) => chunk.type === "text-delta",
    );
    expect(deltas.map((chunk) => chunk.delta)).toEqual(MOCK_SLOW_DELTAS);
  });

  it("emits a createDraftExpense tool call for the expense script", () => {
    const call = buildMockScript("expense").find(
      (chunk) => chunk.type === "tool-call",
    );
    expect(call).toMatchObject({ toolName: "createDraftExpense" });
    expect(() => JSON.parse(call!.input as string)).not.toThrow();
  });

  it("runs through streamText and returns the default reply", async () => {
    const result = streamText({
      model: createMockChatModel(),
      prompt: "hello",
    });
    expect(await result.text).toBe("Hello from the mock model.");
  });
});
