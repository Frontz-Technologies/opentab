import type { ErrorEvent } from "@sentry/nextjs";
import { currentTraceId } from "../logging/trace";

/**
 * Adds the request's trace id as the `trace_id` tag, so an event can be found
 * from a log line or the `x-trace-id` response header. Call it from
 * `beforeSend`, which runs in the request's context.
 */
export function withTraceTag(event: ErrorEvent): ErrorEvent {
  const traceId = currentTraceId();
  if (!traceId) return event;
  return { ...event, tags: { ...event.tags, trace_id: traceId } };
}
