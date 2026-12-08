// Plain code that does not load `lib/ai`, so the MCP route and CLI scripts can
// use it under plain tsx, and the chat UI can import it. Keep server-only code
// out of this module.

/** In-memory sliding-window limiter, per process. */
export { createRateLimiter } from "./rate-limiter";

/** Error text the chat route sends for a failed stream; the UI matches it. */
export const AI_STREAM_FAILURE_TEXT = "AI request failed";
