// Better Auth's trustedOrigins is a CSRF allow-list — every redirectTo /
// callbackURL passed to the API is rejected with 403 "Invalid redirectURL"
// unless its origin is in here. Driving it from a single env var means a
// missing or misformatted env (trailing slash, unset entirely) takes auth
// down hard, so this helper combines:
//
//   1. The origin the request came in on — under our single-tenant cloud,
//      anything reaching the API is necessarily coming through the public
//      domain, so trusting that origin is safe and self-correcting.
//   2. Any of NEXT_PUBLIC_APP_URL / APP_URL / BETTER_AUTH_URL that happen
//      to be set, with trailing slashes stripped.
//
//   3. Development only (NODE_ENV !== "production"): the request's Origin
//      header when it is exactly http://localhost:<port> or
//      http://127.0.0.1:<port>, so a dev server on another port (Next
//      falling back to 3001, a test server) can sign in. Never in production.
//
// Order doesn't matter; Better Auth treats the array as a set of allowed
// origins.
const ENV_KEYS = ["NEXT_PUBLIC_APP_URL", "APP_URL", "BETTER_AUTH_URL"] as const;

// Anchored and exact: no userinfo, path or extra labels can slip through
// (rejects http://localhost.evil.com:3000 and http://localhost:3000@evil.com).
const LOCAL_DEV_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/;

export function deriveTrustedOrigins(request?: Request): string[] {
  const origins = new Set<string>();

  if (process.env.NODE_ENV !== "production") {
    const origin = request?.headers.get("origin");
    if (origin && LOCAL_DEV_ORIGIN.test(origin)) origins.add(origin);
  }

  if (request) {
    try {
      const url = new URL(request.url);
      origins.add(`${url.protocol}//${url.host}`);
    } catch {
      // Unparseable request URL — fall through to env-only origins.
    }
  }

  for (const key of ENV_KEYS) {
    const value = process.env[key];
    if (value) origins.add(value.replace(/\/$/, ""));
  }

  return [...origins];
}
