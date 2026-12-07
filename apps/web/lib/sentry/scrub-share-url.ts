// The accountant share link carries a secret token in its path. Error
// reports must never ship it, so the segment after /share/package/ is
// replaced wherever Sentry records a URL.

const SHARE_SEGMENT = /(\/share\/package\/)[^/?#\s]+/g;

export function scrubShareUrl(url: string): string {
  return url.replace(SHARE_SEGMENT, "$1[token]");
}

interface ScrubbableEvent {
  request?: { url?: string };
  transaction?: string;
  breadcrumbs?: Array<{ data?: Record<string, unknown>; message?: string }>;
}

/** Scrubs the request URL, transaction name and breadcrumbs in place. */
export function scrubShareEventUrls<T extends ScrubbableEvent>(event: T): T {
  if (event.request?.url) event.request.url = scrubShareUrl(event.request.url);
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
