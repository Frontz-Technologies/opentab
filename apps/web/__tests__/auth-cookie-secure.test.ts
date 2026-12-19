import { afterEach, describe, expect, it, vi } from "vitest";

// Better Auth derives the cookie Secure flag from NEXT_PUBLIC_APP_URL.
// Plain-HTTP LAN installs need non-Secure cookies or login silently fails;
// HTTPS installs need Secure, __Secure- prefixed ones. Fails if a Better Auth
// upgrade or a useSecureCookies override changes this.
vi.mock("../lib/db", () => ({ db: {} }));

async function sessionCookieFor(appUrl: string) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", appUrl);
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
  const { auth } = await import("../lib/auth-server");
  const ctx = await auth.$context;
  return ctx.authCookies.sessionToken;
}

// Each test re-imports the auth server with its own env, so imports cannot be
// shared; the suite needs a longer timeout.
describe("Better Auth session cookie Secure flag", { timeout: 30_000 }, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is not Secure when NEXT_PUBLIC_APP_URL is plain HTTP", async () => {
    const cookie = await sessionCookieFor("http://nas.lan:3000");
    expect(cookie.attributes.secure).toBe(false);
    expect(cookie.name).toBe("better-auth.session_token");
  });

  it("is Secure with the __Secure- prefix when NEXT_PUBLIC_APP_URL is HTTPS", async () => {
    const cookie = await sessionCookieFor("https://opentab.example.com");
    expect(cookie.attributes.secure).toBe(true);
    expect(cookie.name).toBe("__Secure-better-auth.session_token");
  });
});
