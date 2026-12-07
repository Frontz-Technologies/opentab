// Client-safe AI values shared by the chat route and the chat UI. Keep server
// code out of this module: `lib/ai` is server-only, so client components
// cannot import from it.

/** Error text the chat route sends for a failed stream; the UI matches it. */
export const AI_STREAM_FAILURE_TEXT = "AI request failed";

/** In-memory sliding-window limiter, per process. Plain code, so the MCP route and the CLI scripts can use it without loading `lib/ai`. */
export { createRateLimiter } from "./rate-limiter";
