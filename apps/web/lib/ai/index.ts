// Public entry point for the AI module; other modules import from here. Client
// components import types from here, shared values from `@/lib/ai-shared`.
import "server-only";

/** Feature flags and env overrides (models, API key, base URL) for the AI features. */
export { getEnvAiApiKey, getEnvAiBaseUrl, isFeatureEnabled } from "./features";

/** Provider presets and base URL validation for OpenAI-compatible endpoints. */
export { AI_PRESETS, findPresetByUrl } from "./presets";
export type { AiPreset } from "./presets";
export { isPrivateBaseUrlAllowed, validateAiBaseUrl } from "./base-url";
export type { AiBaseUrlRejection } from "./base-url";

export { encryptApiKey } from "./encryption";

/** One small real request per model for "Test connection"; nothing is stored. */
export { resolveTestTarget, runAiConnectionTest } from "./connection-test";

/** Maps a failed connection test to a message code, never the raw message. */

/**
 * Server-only readers; they can return the decrypted API key. Never import from
 * a client component: server-only fails the build. They stay out of the "use
 * server" actions file.
 */
export {
  getAiSettings,
  getAiSettingsRow,
  getAiSettingsSecret,
  getAiSettingsSecretResult,
  getAiSetupState,
  isReceiptExtractionEnabled,
  isBaseUrlDeploymentControlled,
  isStoredBaseUrlRejected,
} from "./settings";
export type { AiSecret } from "./settings";

/** What a model takes: tools, image, file as yes, no or unknown. */
export { modelCapabilities } from "./model-capabilities";
export type { CapabilityFlag, ModelCapabilities } from "./model-capabilities";

/** Drops saved tool parts whose tool is no longer offered, before the history goes to the model. */
export { dropUnknownToolParts } from "./drop-unknown-tool-parts";
export { dropStaleReasoning } from "./drop-stale-reasoning";

export {
  createAiProvider,
  createChatModel,
  type AiUsageContext,
} from "./provider";
export { RESPONSE_HEAD_TIMEOUT_MS } from "./pinned-fetch";
