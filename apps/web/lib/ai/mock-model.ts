import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
  buildMockScript,
  pickMockScriptKind,
  type MockScriptKind,
} from "@/lib/ai/mock-model-scripts";

const CHUNK_DELAY_MS: Record<MockScriptKind, number> = {
  default: 0,
  slow: 300,
  error: 0,
  expense: 0,
  invoice: 0,
  code: 0,
  tool: 0,
  "tool-fail": 0,
  "tool-extra": 0,
  tables: 0,
  "after-tool": 0,
};

/**
 * Scripted model for e2e runs. Only `createAiProvider` returns it, and only
 * when `OPENTAB_E2E_MOCK_MODEL=1`. The last user text picks the script.
 */
export function createMockChatModel() {
  return new MockLanguageModelV4({
    doStream: async (options) => {
      const kind = pickMockScriptKind(options.prompt);
      return {
        stream: simulateReadableStream({
          chunks: buildMockScript(kind, options.prompt),
          initialDelayInMs: 0,
          chunkDelayInMs: CHUNK_DELAY_MS[kind],
        }),
      } as Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
    },
  });
}
