// Strips the secret token from accountant share links (/share/package/) before
// Sentry records a URL.

import { scrubSharePath } from "@/lib/share-paths";

interface ScrubbableEvent {
  request?: {
    url?: string;
    data?: unknown;
    cookies?: unknown;
    headers?: Record<string, unknown>;
  };
  transaction?: string;
  breadcrumbs?: Array<{ data?: Record<string, unknown>; message?: string }>;
}

/**
 * Scrubs share tokens from the request URL, transaction name and breadcrumbs in
 * place. Share requests also drop body (password), cookies and headers: Sentry
 * attaches them to errors raised during the request.
 */
export function scrubShareEventUrls<T extends ScrubbableEvent>(event: T): T {
  const request = event.request;
  if (request?.url) {
    const scrubbed = scrubSharePath(request.url);
    if (scrubbed !== request.url) {
      delete request.data;
      delete request.cookies;
      if (request.headers) {
        delete request.headers.cookie;
        delete request.headers.Cookie;
        delete request.headers.referer;
        delete request.headers.Referer;
      }
    }
    request.url = scrubbed;
  }
  if (event.transaction) event.transaction = scrubSharePath(event.transaction);
  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = scrubSharePath(crumb.message);
    const url = crumb.data?.url;
    if (crumb.data && typeof url === "string") {
      crumb.data.url = scrubSharePath(url);
    }
  }
  return event;
}
