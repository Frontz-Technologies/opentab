/**
 * The only paths a visitor without a session may reach for the accountant
 * share link. Used by the middleware, so it must stay free of Next imports
 * and Node-only code. Exact patterns, not prefixes: a prefix would also open
 * `/share/package/<anything>` and every route added under it later.
 */
const TOKEN = "[A-Za-z0-9_-]{43}";
const SHARE_PATH = new RegExp(
  `^/share/package/${TOKEN}(?:/(?:unlock|download))?$`,
);

/** True for the share page, its unlock route and its download route. */
export function isSharePath(pathname: string): boolean {
  return SHARE_PATH.test(pathname);
}

/**
 * Headers for every response on a share path (page, redirects, errors).
 * No script runs on the page, so scripts are off; the only form posts to
 * this site; nothing can frame it.
 */
export const SHARE_HEADERS: Readonly<Record<string, string>> = {
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'none'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
};

const SHARE_SEGMENT = /(\/share\/package\/)[^/?#\s]+/g;

/** Replaces the secret segment after `/share/package/` wherever it appears. */
export function scrubSharePath(text: string): string {
  return text.replace(SHARE_SEGMENT, "$1[token]");
}
