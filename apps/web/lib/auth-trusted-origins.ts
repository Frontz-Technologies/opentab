// Better Auth 403s a redirectTo/callbackURL whose origin is not listed here.
// Trusts the request origin (single-tenant cloud) plus any set env URL, trailing
// slash stripped. Outside production only, also an Origin of exactly
// http://localhost:<port> or http://127.0.0.1:<port>.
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
