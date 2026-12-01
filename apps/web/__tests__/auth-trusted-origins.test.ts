import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { deriveTrustedOrigins } from "../lib/auth-trusted-origins";

const ENVS = ["NEXT_PUBLIC_APP_URL", "APP_URL", "BETTER_AUTH_URL"] as const;

describe("deriveTrustedOrigins", () => {
  beforeEach(() => {
    for (const k of ENVS) delete process.env[k];
  });

  it("always includes the origin the request came in on", () => {
    const req = new Request("https://app.opentab.tech/api/auth/foo");
    expect(deriveTrustedOrigins(req)).toContain("https://app.opentab.tech");
  });

  it("includes NEXT_PUBLIC_APP_URL when set and strips trailing slash", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.opentab.tech/";
    const req = new Request("https://other.example.com/api/auth/foo");
    const origins = deriveTrustedOrigins(req);
    expect(origins).toContain("https://app.opentab.tech");
    expect(origins).toContain("https://other.example.com");
  });

  it("falls through APP_URL and BETTER_AUTH_URL when NEXT_PUBLIC_APP_URL is unset", () => {
    process.env.APP_URL = "https://app.opentab.tech";
    process.env.BETTER_AUTH_URL = "https://auth.opentab.tech";
    const req = new Request("https://x.test/api");
    const origins = deriveTrustedOrigins(req);
    expect(origins).toContain("https://app.opentab.tech");
    expect(origins).toContain("https://auth.opentab.tech");
  });

  it("returns the request origin alone when no env is set", () => {
    const req = new Request("https://app.opentab.tech/api/auth/foo");
    expect(deriveTrustedOrigins(req)).toEqual(["https://app.opentab.tech"]);
  });

  it("deduplicates when env and request origin agree", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.opentab.tech";
    const req = new Request("https://app.opentab.tech/api/auth/foo");
    const origins = deriveTrustedOrigins(req);
    expect(
      origins.filter((o) => o === "https://app.opentab.tech"),
    ).toHaveLength(1);
  });

  it("handles undefined request (Better Auth calls without it at static init)", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.opentab.tech";
    expect(deriveTrustedOrigins()).toEqual(["https://app.opentab.tech"]);
    expect(deriveTrustedOrigins(undefined)).toEqual([
      "https://app.opentab.tech",
    ]);
  });
});

describe("deriveTrustedOrigins: local dev origins", () => {
  const reqFrom = (origin: string) =>
    new Request("http://localhost:3000/api/auth/sign-in/email", {
      headers: { origin },
    });

  beforeEach(() => {
    for (const k of ENVS) delete process.env[k];
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("trusts http://localhost:<any port> in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(deriveTrustedOrigins(reqFrom("http://localhost:3001"))).toContain(
      "http://localhost:3001",
    );
  });

  it("trusts http://127.0.0.1:<any port> in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(deriveTrustedOrigins(reqFrom("http://127.0.0.1:4555"))).toContain(
      "http://127.0.0.1:4555",
    );
  });

  it("does not trust another localhost port in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(
      deriveTrustedOrigins(reqFrom("http://localhost:3001")),
    ).not.toContain("http://localhost:3001");
  });

  it("trusts only the configured origin in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(deriveTrustedOrigins(reqFrom("http://127.0.0.1:3001"))).toEqual([
      "http://localhost:3000",
    ]);
  });

  it.each([
    "http://localhost.evil.com:3000",
    "http://localhost:3000@evil.com",
    "http://evil.com:3000#http://localhost:3000",
    "https://localhost:3001",
    "http://localhost",
    "http://localhost:abc",
  ])("never trusts %s", (origin) => {
    for (const env of ["development", "production"]) {
      vi.stubEnv("NODE_ENV", env);
      const origins = deriveTrustedOrigins(reqFrom(origin));
      expect(origins).not.toContain(origin);
      expect(origins).toEqual(["http://localhost:3000"]);
    }
  });

  it("does not trust a LAN address in development unless configured", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(
      deriveTrustedOrigins(reqFrom("http://192.168.1.5:3000")),
    ).not.toContain("http://192.168.1.5:3000");
    process.env.NEXT_PUBLIC_APP_URL = "http://192.168.1.5:3000";
    expect(deriveTrustedOrigins(reqFrom("http://192.168.1.5:3000"))).toContain(
      "http://192.168.1.5:3000",
    );
  });
});
