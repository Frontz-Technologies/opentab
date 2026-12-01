import { afterEach, describe, expect, it, vi } from "vitest";

// Pins how Better Auth derives the cookie Secure flag from our static
// baseURL (NEXT_PUBLIC_APP_URL in lib/auth-server.ts). Plain-HTTP LAN
// installs (http://nas.lan:3000) need non-Secure cookies or the browser
// drops them and login silently fails; HTTPS installs must get Secure,
// __Secure- prefixed cookies. If a Better Auth upgrade or an
// `advanced.useSecureCookies` override changes this, this test fails.
vi.mock("../lib/db", () => ({ db: {} }));

async function sessionCookieFor(appUrl: string) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", appUrl);
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
  const { auth } = await import("../lib/auth-server");
  const ctx = await auth.$context;
  return ctx.authCookies.sessionToken;
}

// Each test resets modules and re-imports the whole auth server, which takes
// about a second on an idle machine and several under load. The env differs
// per test, so the import cannot be shared; give the file more room instead
// of raising the global timeout.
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
