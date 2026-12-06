import { createOpenAI } from "@ai-sdk/openai";
import { createMockChatModel } from "@/lib/ai/mock-model";
import { createLogger } from "@/lib/logging";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const log = createLogger("ai-provider");

export function createAiProvider(apiKey: string, model: string) {
  if (process.env.OPENTAB_E2E_MOCK_MODEL === "1") {
    log.warn("OPENTAB_E2E_MOCK_MODEL is set: using the scripted mock model");
    return createMockChatModel();
  }

  const openrouter = createOpenAI({
    apiKey,
    baseURL: OPENROUTER_BASE_URL,
  });

  return openrouter(model);
}
