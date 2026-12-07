// Plain code that does not load `lib/ai`, so the MCP route and CLI scripts can
// use it under plain tsx. Keep server-only code out of this module.

/** In-memory sliding-window limiter, per process. */
export { createRateLimiter } from "./rate-limiter";
