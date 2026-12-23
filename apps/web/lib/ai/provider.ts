import { createOpenAI } from "@ai-sdk/openai";
import { meteredModel, type UsageMeta } from "@/lib/ai-usage";
import { createLogger } from "@/lib/logging";
import { getEnvAiApiKey } from "./features";
import { createPinnedFetch } from "./pinned-fetch";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const log = createLogger("ai-provider");

/** Who the call is for. The key source follows `getAiSettingsSecretResult`: an env key wins. */
export type AiUsageContext = Omit<UsageMeta, "keySource">;

export function createAiProvider(
  apiKey: string,
  model: string,
  baseUrl?: string,
  usage?: AiUsageContext,
) {
  const built = buildModel(apiKey, model, baseUrl);
  if (!usage) return built;
  return meteredModel(built, {
    ...usage,
    keySource: getEnvAiApiKey() ? "deployment" : "org",
  });
}

function buildModel(apiKey: string, model: string, baseUrl?: string) {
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
 * Chat model factory. OPENTAB_E2E_MOCK_MODEL=1 dynamically imports the mock so
 * it and ai/test stay out of the production bundle.
 */
export async function createChatModel(
  apiKey: string,
  model: string,
  baseUrl?: string,
  usage?: AiUsageContext,
) {
  if (process.env.OPENTAB_E2E_MOCK_MODEL === "1") {
    log.warn("OPENTAB_E2E_MOCK_MODEL is set: using the scripted mock model");
    const { createMockChatModel } = await import("@/lib/ai/mock-model");
    return createMockChatModel();
  }

  return createAiProvider(apiKey, model, baseUrl, usage);
}

/**
 * Sends earlier replies in full: the default provider uses item_reference ids,
 * which a stateless gateway cannot resolve, so the model loses its own replies.
 * A custom base URL uses chat-completions, which has no references.
 */
export function chatProviderOptions(baseUrl?: string) {
  return baseUrl ? undefined : { openai: { store: false } };
}
