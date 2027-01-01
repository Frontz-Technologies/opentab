/**
 * Logging public surface. Implementation in `./logger`.
 */
export { createLogger } from "./logger";
export { currentTraceId } from "./trace";
export { redactRemote } from "./redact";
export { scrubText } from "./scrub-text";
export { flushRemote } from "./flush";
export { flushOnShutdown } from "./flush-on-shutdown";
