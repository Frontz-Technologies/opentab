import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import IORedis from "ioredis";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "@opentab/db/schema";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { createAuthRateLimitStorage } from "@/lib/rate-limit";
import { authErrorMessage } from "@/lib/auth-errors";

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

describe("sign-in with the rate limit store down", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let redis: IORedis;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    redis = new IORedis("redis://127.0.0.1:1", {
      enableOfflineQueue: false,
      lazyConnect: true,
      retryStrategy: () => null,
    });
    redis.on("error", () => {});
  }, 60_000);

  afterAll(async () => {
    redis.disconnect();
    await teardown();
  });

  it("is refused with 429 and a wait time, not a 500", async () => {
    const auth = betterAuth({
      secret: "test-secret-test-secret-test-secret-0123",
      baseURL: "http://localhost:3000",
      database: drizzleAdapter(db, { provider: "pg", schema }),
      emailAndPassword: { enabled: true },
      rateLimit: {
        enabled: true,
        customStorage: createAuthRateLimitStorage({
          secret: "test-secret",
          redis,
        }),
      },
    });

    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({ email: "a@example.test", password: "x" }),
      }),
    );

    expect(res.status).toBe(429);
    const retry = Number(res.headers.get("x-retry-after"));
    expect(retry).toBeGreaterThanOrEqual(1);

    // The auth pages turn that into the translated "try again" message.
    const t = vi.fn((key: string) => key);
    authErrorMessage(t as never, { status: res.status }, retry);
    expect(t).toHaveBeenCalledWith("rateLimited", { seconds: retry });
  });
});
