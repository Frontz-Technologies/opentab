import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import IORedis from "ioredis";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "@opentab/db/schema";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { createAuthRateLimitStorage } from "@/lib/rate-limit";

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const origin = "http://localhost:3000";

describe("auth paths with the rate limit store down", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let redis: IORedis;
  let auth: ReturnType<typeof makeAuth>;
  let cookie: string;

  function makeAuth() {
    return betterAuth({
      secret: "test-secret-test-secret-test-secret-0123",
      baseURL: origin,
      database: drizzleAdapter(db, { provider: "pg", schema }),
      emailAndPassword: { enabled: true },
      rateLimit: {
        enabled: true,
        customStorage: createAuthRateLimitStorage({
          secret: "test-secret",
          redis,
        }),
        // Same rule as lib/auth-server.ts.
        customRules: { "/sign-out": false },
      },
    });
  }

  const call = (path: string, init: RequestInit = {}) =>
    auth.handler(
      new Request(`${origin}/api/auth${path}`, {
        ...init,
        headers: {
          "content-type": "application/json",
          origin,
          cookie,
          ...init.headers,
        },
      }),
    );

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    redis = new IORedis("redis://127.0.0.1:1", {
      enableOfflineQueue: false,
      lazyConnect: true,
      retryStrategy: () => null,
    });
    redis.on("error", () => {});
    auth = makeAuth();
    // The in-process API is not rate limited, so signing in works here.
    const { headers } = await auth.api.signUpEmail({
      body: {
        name: "A",
        email: "a@example.test",
        password: "password-1234",
        country: "GR",
        currency: "EUR",
      },
      returnHeaders: true,
    });
    cookie = (headers.getSetCookie() ?? [])
      .map((c) => c.split(";")[0])
      .join("; ");
  }, 60_000);

  afterAll(async () => {
    redis.disconnect();
    await teardown();
  });

  it("still reads the session", async () => {
    const res = await call("/get-session");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      user: { email: "a@example.test" },
    });
  });

  it("refuses sign-in", async () => {
    const res = await call("/sign-in/email", {
      method: "POST",
      body: JSON.stringify({ email: "a@example.test", password: "x" }),
    });
    expect(res.status).toBe(429);
  });

  it("refuses a password reset request", async () => {
    const res = await call("/request-password-reset", {
      method: "POST",
      body: JSON.stringify({ email: "a@example.test" }),
    });
    expect(res.status).toBe(429);
  });

  it.each(["/oauth2/token", "/new-plugin/x"])(
    "refuses an unlisted path (%s)",
    async (path) => {
      const res = await call(path, { method: "POST", body: "{}" });
      expect(res.status).toBe(429);
    },
  );

  it("signs out, and the session is gone afterwards", async () => {
    const out = await call("/sign-out", { method: "POST", body: "{}" });
    expect(out.status).toBe(200);
    const after = await call("/get-session");
    expect(await after.json()).toBeNull();
  });
});
