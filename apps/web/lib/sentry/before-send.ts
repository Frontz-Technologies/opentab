// Drops health checks, static requests and Better Auth's deliberate URL
// refusals. No SDK dependency, so it stays testable.

import { toQueryError } from "@opentab/db/query-error";
import type { Breadcrumb, ErrorEvent, EventHint } from "@sentry/nextjs";
import { scrubText } from "@/lib/logging";
import { scrubShareEventUrls } from "./scrub-share-url";

// Match the parsed pathname, not the raw URL, so /foo/api/healthz does not
// match the /api/healthz prefix.
const DROPPED_PATH_PREFIXES = [
  "/api/healthz",
  "/_next/static/",
  "/_next/image",
];

const DROPPED_MESSAGE_FRAGMENTS = [
  "Invalid redirectURL",
  "Invalid origin",
  "Invalid callbackURL",
];

function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    // Sentry sometimes records request.url as a path-only string when
    // the runtime can't resolve a base. Fall back to the raw value.
    return url;
  }
}

function scrubBreadcrumb(crumb: Breadcrumb): void {
  if (crumb.message) crumb.message = scrubText(crumb.message, 500);
  for (const [key, value] of Object.entries(crumb.data ?? {})) {
    if (typeof value === "string") crumb.data![key] = scrubText(value, 500);
  }
}

/** A database error, as a cause or in a list, loses its statement and values. */
function cleanDatabaseErrors(event: ErrorEvent, err: unknown, depth = 0): void {
  if (!(err instanceof Error) || depth > 5) return;
  const clean = toQueryError(err);
  if (clean !== err) {
    const raw = [err.message, (err.cause as Error | undefined)?.message];
    for (const value of event.exception?.values ?? []) {
      if (raw.includes(value.value)) value.value = (clean as Error).message;
    }
  }
  const listed = (err as Partial<AggregateError>).errors ?? [];
  for (const next of [err.cause, ...listed]) {
    cleanDatabaseErrors(event, next, depth + 1);
  }
}

export function beforeSend(
  event: ErrorEvent,
  hint: EventHint,
): ErrorEvent | null {
  const rawUrl = event.request?.url ?? "";
  const pathname = pathnameOf(rawUrl);
  if (DROPPED_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return null;
  }

  const message =
    hint.originalException instanceof Error
      ? hint.originalException.message
      : String(hint.originalException ?? "");
  if (
    DROPPED_MESSAGE_FRAGMENTS.some((fragment) => message.includes(fragment))
  ) {
    return null;
  }

  cleanDatabaseErrors(event, hint.originalException);
  // Messages are free text: the exception values and the event message go
  // through the same scrubber as remote log lines.
  for (const value of event.exception?.values ?? []) {
    if (value.value) value.value = scrubText(value.value, 500);
  }
  if (event.message) event.message = scrubText(event.message, 500);

  // Share first: it also drops the body and cookies of a share request.
  scrubShareEventUrls(event);
  // Request paths are scrubbed like log text.
  const request = event.request;
  if (request?.url) request.url = scrubText(request.url, 500);
  if (event.transaction) event.transaction = scrubText(event.transaction, 500);
  event.breadcrumbs?.forEach(scrubBreadcrumb);
  return event;
}
