import { anthropicModelCapabilities, createAnthropic } from "@ai-sdk/anthropic";
import {
  createGoogleGenerativeAI,
  googleModelCapabilities,
} from "@ai-sdk/google";
import { createOpenAI, openaiModelCapabilities } from "@ai-sdk/openai";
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

/**
 * The maker package's own catalogue entry for a model, or undefined when it
 * does not list it. Here because only this file may import the packages.
 */
export function catalogueEntry(kind: AiKind, model: string): unknown {
  switch (kind) {
    case "anthropic":
      return anthropicModelCapabilities(model);
    case "openai":
      return openaiModelCapabilities(model);
    case "google":
      return googleModelCapabilities(model);
    default:
      return undefined;
  }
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
