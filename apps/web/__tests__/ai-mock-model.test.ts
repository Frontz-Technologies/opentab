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
    ["[e2e:invoice:11111111-1111-4111-8111-111111111111]", "invoice"],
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

  it("picks the tool scripts from their markers", () => {
    expect(
      pickMockScriptKind(
        userPrompt("[e2e:tool:report:insight:list_top_clients] x"),
      ),
    ).toBe("tool");
    expect(pickMockScriptKind(userPrompt("[e2e:tool-fail] x"))).toBe(
      "tool-fail",
    );
  });

  it("calls the named report through the act tool with empty input", () => {
    const call = buildMockScript(
      "tool",
      userPrompt("[e2e:tool:report:insight:get_revenue_summary]"),
    ).find((chunk) => chunk.type === "tool-call");
    expect(call).toMatchObject({ toolName: "report" });
    expect(JSON.parse(call!.input as string)).toEqual({
      entity: "insight",
      action: "get_revenue_summary",
      input: {},
    });
  });

  it("calls a tool with an argument it does not have for the tool-extra script", () => {
    expect(pickMockScriptKind(userPrompt("[e2e:tool-extra] x"))).toBe(
      "tool-extra",
    );
    const call = buildMockScript("tool-extra").find(
      (chunk) => chunk.type === "tool-call",
    );
    expect(JSON.parse(call!.input as string)).toHaveProperty("orgId");
  });

  it("calls a tool with input it refuses for the tool-fail script", () => {
    const call = buildMockScript("tool-fail").find(
      (chunk) => chunk.type === "tool-call",
    );
    expect(call).toMatchObject({ toolName: "report" });
    expect(JSON.parse(call!.input as string).input).toEqual({
      period: "never",
    });
  });

  it("writes the headline number of the tool result after a tool ran", () => {
    const withOutput = (output: unknown): Prompt => [
      ...userPrompt("[e2e:tool:get_revenue_summary]"),
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c",
            toolName: "get_revenue_summary",
            output,
          },
        ],
      } as never,
    ];
    const text = (prompt: Prompt) =>
      buildMockScript("after-tool", prompt).find(
        (chunk) => chunk.type === "text-delta",
      )?.delta;

    expect(text(withOutput({ type: "json", value: { total: 1240.5 } }))).toBe(
      "Total: 1240.5",
    );
    expect(text(withOutput({ type: "error-text", value: "boom" }))).toBe(
      "The data could not be loaded.",
    );
    // A shared tool reports a failure as its result.
    expect(
      text(
        withOutput({
          type: "json",
          value: { error: { code: "invalid_input", message: "x" } },
        }),
      ),
    ).toBe("The data could not be loaded.");
    // A rejected draft is not a failed lookup.
    expect(text(withOutput({ type: "execution-denied" }))).toBe("Done.");
  });

  it("streams the slow script as one text delta per word", () => {
    const deltas = buildMockScript("slow").filter(
      (chunk) => chunk.type === "text-delta",
    );
    expect(deltas.map((chunk) => chunk.delta)).toEqual(MOCK_SLOW_DELTAS);
  });

  it("emits a bookExpense tool call for the expense script", () => {
    const call = buildMockScript("expense").find(
      (chunk) => chunk.type === "tool-call",
    );
    expect(call).toMatchObject({ toolName: "bookExpense" });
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
