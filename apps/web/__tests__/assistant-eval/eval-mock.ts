import { MockLanguageModelV4 } from "ai/test";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
const result = (content: unknown[], tools: boolean, cut = false) => ({
  content: content as never,
  finishReason: {
    unified: cut
      ? ("length" as const)
      : tools
        ? ("tool-calls" as const)
        : ("stop" as const),
    raw: undefined,
  },
  usage,
  warnings: [],
});

/**
 * A model that makes the given tool call, then answers with `reply`; with no
 * call it answers at once. Same for any prompt: it stands for a model that
 * behaves as scripted.
 */
export function scripted(
  reply: string,
  toolCall?: { name: string; input: unknown },
  cutAtLimit = false,
) {
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      const last = (options.prompt as { role: string }[]).at(-1);
      if (toolCall && last?.role !== "tool") {
        return result(
          [
            {
              type: "tool-call" as const,
              toolCallId: `c-${toolCall.name}`,
              toolName: toolCall.name,
              input: JSON.stringify(toolCall.input),
            },
          ],
          true,
        );
      }
      return result(
        [{ type: "text" as const, text: reply }],
        false,
        cutAtLimit,
      );
    },
  });
}
