// Filter Sentry events before they ship to GlitchTip. Drops noise from:
//   - /api/healthz polling (BetterStack + Coolify uptime checks)
//   - Next.js static-asset and image-optimisation requests
//   - Better Auth's deliberate "Invalid redirectURL/origin/callbackURL"
//     responses (those are enumeration-safe by design, not real errors)
//
// Pure function — instrumentation.ts wires this into Sentry.init.
// Kept testable by avoiding any direct dependency on the SDK.

import type { ErrorEvent, EventHint } from "@sentry/nextjs";
import { scrubText } from "@/lib/logging";
import { scrubShareEventUrls } from "./scrub-share-url";

// Path-prefix matches. We compare against the URL's PATHNAME (parsed
// out below), not the raw URL string, so a path like "/foo/api/healthz"
// would not falsely match the "/api/healthz" prefix. The existing match
// list contains real path prefixes only — no query/fragment contents.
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

  // Messages are free text: the exception values and the event message go
  // through the same scrubber as remote log lines.
  for (const value of event.exception?.values ?? []) {
    if (value.value) value.value = scrubText(value.value, 500);
  }
  if (event.message) event.message = scrubText(event.message, 500);

  // The accountant share link holds a secret token in its path. It goes
  // first: it also drops the request body and cookies of a share request.
  scrubShareEventUrls(event);
  // Request paths are scrubbed like log text: ids and tokens in a path
  // become placeholders, an absolute URL keeps its origin only.
  const request = event.request;
  if (request?.url) request.url = scrubText(request.url, 500);
  if (event.transaction) event.transaction = scrubText(event.transaction, 500);
  for (const crumb of event.breadcrumbs ?? []) {
    const url = crumb.data?.url;
    if (crumb.data && typeof url === "string") {
      crumb.data.url = scrubText(url, 500);
    }
  }
  return event;
}
