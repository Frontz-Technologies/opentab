import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { defaultSettingsMiddleware, wrapLanguageModel } from "ai";
import { meteredModel, type UsageMeta } from "@/lib/ai-usage";
import { createLogger } from "@/lib/logging";
import { createPinnedFetch } from "./pinned-fetch";
import { aiKindForUrl, AI_PRESETS, type AiKind } from "./presets";

const log = createLogger("ai-provider");

/** Who the call is for; `keySource` comes from the settings the key was read from. */
export type AiUsageContext = UsageMeta;

export function createAiProvider(
  apiKey: string,
  model: string,
  baseUrl: string | undefined,
  usage: AiUsageContext,
) {
  const kind = aiKindForUrl(baseUrl);
  return meteredModel(
    buildModel(
      kind,
      apiKey,
      model,
      baseUrl || AI_PRESETS[0].baseUrl,
      usage.orgId,
    ),
    usage,
  );
}

// OpenAI keeps a response for 30 days unless told not to, and the Responses
// format then sends earlier replies as item references, which a stateless
// gateway cannot resolve. Compatible endpoints may refuse the unknown field.
const NOT_STORED = defaultSettingsMiddleware({
  settings: { providerOptions: { openai: { store: false } } },
});

function buildModel(
  kind: AiKind,
  apiKey: string,
  model: string,
  baseURL: string,
  orgId: string,
) {
  const options = { apiKey, baseURL, fetch: createPinnedFetch(orgId) };
  switch (kind) {
    case "anthropic":
      return createAnthropic(options)(model);
    case "google":
      return createGoogleGenerativeAI(options)(model);
    case "openai":
    case "openrouter":
      return wrapLanguageModel({
        model: createOpenAI(options)(model),
        middleware: NOT_STORED,
      });
    case "compatible":
      // Custom endpoints mostly implement only /chat/completions, not the
      // Responses format.
      return createOpenAI(options).chat(model);
  }
}

/**
 * Chat model factory. OPENTAB_E2E_MOCK_MODEL=1 dynamically imports the mock so
 * it and ai/test stay out of the production bundle.
 */
export async function createChatModel(
  apiKey: string,
  model: string,
  baseUrl: string | undefined,
  usage: AiUsageContext,
) {
  if (process.env.OPENTAB_E2E_MOCK_MODEL === "1") {
    log.warn("OPENTAB_E2E_MOCK_MODEL is set: using the scripted mock model");
    const { createMockChatModel } = await import("@/lib/ai/mock-model");
    return meteredModel(createMockChatModel(), usage);
  }

  return createAiProvider(apiKey, model, baseUrl, usage);
}
