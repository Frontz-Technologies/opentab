// Public surface of the AI module. Other modules import from here; the rest
// of lib/ai is still reached by deep imports until it migrates (see AGENTS.md,
// "Migrations in progress").

/** Feature flags and model overrides for the AI features. */
export { getFeatureModel, isFeatureEnabled } from "./features";
export type { AiFeature } from "./features";

/** Error text the chat route sends for a failed stream. */
export { AI_STREAM_FAILURE_TEXT } from "./types";

/** In-memory sliding-window limiter, per process. */
export { createRateLimiter } from "./rate-limiter";
