import { createOpenAI } from "@ai-sdk/openai";
import { createLogger } from "@/lib/logging";
import { createPinnedFetch } from "./pinned-fetch";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const log = createLogger("ai-provider");

export function createAiProvider(
  apiKey: string,
  model: string,
  baseUrl?: string,
) {
  if (baseUrl) {
    // Custom OpenAI-compatible endpoints mostly implement only
    // /chat/completions, so use the chat model rather than the Responses one.
    const custom = createOpenAI({
      apiKey,
      baseURL: baseUrl,
      fetch: createPinnedFetch(),
    });
    return custom.chat(model);
  }

  const openrouter = createOpenAI({
    apiKey,
    baseURL: OPENROUTER_BASE_URL,
  });

  return openrouter(model);
}

/**
 * Model for the chat route. With `OPENTAB_E2E_MOCK_MODEL=1` it is the scripted
 * mock. The mock loads by dynamic import so it, and `ai/test`, stay out of the
 * production bundle unless the switch is on.
 */
export async function createChatModel(
  apiKey: string,
  model: string,
  baseUrl?: string,
) {
  if (process.env.OPENTAB_E2E_MOCK_MODEL === "1") {
    log.warn("OPENTAB_E2E_MOCK_MODEL is set: using the scripted mock model");
    const { createMockChatModel } = await import("@/lib/ai/mock-model");
    return createMockChatModel();
  }

  return createAiProvider(apiKey, model, baseUrl);
}

/**
 * Provider options for the chat route. The Responses API of the default
 * provider otherwise sends earlier replies as `item_reference` ids, which a
 * stateless gateway cannot resolve: the model would lose its own replies.
 * `store: false` sends them in full. A custom base URL uses the chat model,
 * which never sends references, so it gets no extra field.
 */
export function chatProviderOptions(baseUrl?: string) {
  return baseUrl ? undefined : { openai: { store: false } };
}
