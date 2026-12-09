// The accountant share link carries a secret token in its path. Error
// reports must never ship it, so the segment after /share/package/ is
// replaced wherever Sentry records a URL.

const SHARE_SEGMENT = /(\/share\/package\/)[^/?#\s]+/g;

export function scrubShareUrl(url: string): string {
  return url.replace(SHARE_SEGMENT, "$1[token]");
}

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
 * Scrubs the request URL, transaction name and breadcrumbs in place. On a
 * share request the body (the password), cookies and headers go too: Sentry
 * attaches them to an error raised while the request is handled.
 */
export function scrubShareEventUrls<T extends ScrubbableEvent>(event: T): T {
  const request = event.request;
  if (request?.url) {
    const scrubbed = scrubShareUrl(request.url);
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
  if (event.transaction) event.transaction = scrubShareUrl(event.transaction);
  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = scrubShareUrl(crumb.message);
    const url = crumb.data?.url;
    if (crumb.data && typeof url === "string") {
      crumb.data.url = scrubShareUrl(url);
    }
  }
  return event;
}
