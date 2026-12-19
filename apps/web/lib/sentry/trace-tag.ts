import type { ErrorEvent } from "@sentry/nextjs";
import { currentTraceId } from "@/lib/logging";

/**
 * Tags the event with the request's trace_id so it matches log lines and the
 * x-trace-id header. Call from beforeSend, in request context.
 */
export function withTraceTag(event: ErrorEvent): ErrorEvent {
  const traceId = currentTraceId();
  if (!traceId) return event;
  return { ...event, tags: { ...event.tags, trace_id: traceId } };
}
