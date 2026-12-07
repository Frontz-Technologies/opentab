// Public surface of the AI module. Other modules import from here; the rest
// of lib/ai is still reached by deep imports until it migrates (see AGENTS.md,
// "Migrations in progress").
//
// Server-only: it re-exports the settings readers. Client components import
// types from here, or shared values from `@/lib/ai-shared`.
import "server-only";

/** Feature flags and env overrides (models, API key, base URL) for the AI features. */
export {
  getEnvAiApiKey,
  getEnvAiBaseUrl,
  getFeatureModel,
  isFeatureEnabled,
} from "./features";
export type { AiFeature } from "./features";

/** Provider presets and base URL validation for OpenAI-compatible endpoints. */
export { AI_PRESETS, findPresetByUrl } from "./presets";
export type { AiPreset } from "./presets";
export { isPrivateBaseUrlAllowed, validateAiBaseUrl } from "./base-url";
export type { AiBaseUrlRejection, AiBaseUrlResult } from "./base-url";

/** Maps a failed connection test to a message code, never the raw message. */
export { classifyAiConnectionError } from "./connection-error";
export type { AiConnectionErrorCode } from "./connection-error";

/**
 * Server-only settings readers (they can return the decrypted API key).
 * Never import these from a client component; `server-only` fails the build
 * if that happens. They are deliberately not in the "use server" actions file.
 */
export {
  getAiSettings,
  getAiSettingsRow,
  getAiSettingsSecret,
  getAiSettingsSecretResult,
  getModelCapabilities,
  isAiChatEnabled,
  isBaseUrlDeploymentControlled,
  isStoredBaseUrlRejected,
  isReceiptExtractionEnabled,
} from "./settings";
export type { AiSettingsPublic, ModelCapabilities } from "./settings";
/** Error text the chat route sends for a failed stream. */
export { AI_STREAM_FAILURE_TEXT } from "./types";

/** In-memory sliding-window limiter, per process. */
export { createRateLimiter } from "./rate-limiter";
