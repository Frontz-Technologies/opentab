import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const database = vi.hoisted(() => ({ db: null as TestDatabase | null }));
vi.mock("@/lib/db", () => ({
  get db() {
    return database.db;
  },
}));

// This file tests which client a bucket belongs to, not Redis.
vi.mock("@/lib/rate-limit", async () => {
  const { fakeAuthStorage } = await import("./helpers/fake-rate-limit");
  return { createAuthRateLimitStorage: () => fakeAuthStorage() };
});

const appUrl = "https://opentab.example.test";

async function loadAuthRoute(trustedProxies: string | undefined) {
  vi.stubEnv("TRUSTED_PROXIES", trustedProxies);
  return import("@/app/api/auth/[...all]/route");
}

function signInRequest(forwardedFor?: string) {
  const headers = new Headers({
    "content-type": "application/json",
    origin: appUrl,
  });
  if (forwardedFor) headers.set("x-forwarded-for", forwardedFor);

  return new Request(`${appUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      email: "missing@example.test",
      password: "example-password",
    }),
  });
}

describe("production auth route rate limiting", { timeout: 30_000 }, () => {
  let teardown: () => Promise<void>;
  let now = Date.parse("2026-06-01T00:00:00Z");

  beforeAll(async () => {
    const testDb = await createTestDb();
    database.db = testDb.db;
    teardown = testDb.teardown;
  }, 30_000);

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", appUrl);
    // Better Auth keeps its in-memory counters across auth instances.
    now += 60_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await teardown?.();
  });

  it("limits direct traffic with no forwarding metadata and resets after 10 seconds", async () => {
    const { POST } = await loadAuthRoute(undefined);

    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await POST(signInRequest())).status).toBe(401);
    }
    const limited = await POST(signInRequest());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("x-retry-after")).toBe("10");

    now += 10_000;
    const allowed = await POST(signInRequest());
    expect(allowed.status).toBe(401);
    expect(await allowed.json()).toMatchObject({
      code: "INVALID_EMAIL_OR_PASSWORD",
    });
  });

  it.each([undefined, " \t "])(
    "shares one direct bucket for all forwarding metadata with TRUSTED_PROXIES=%j",
    async (trustedProxies) => {
      const { POST } = await loadAuthRoute(trustedProxies);

      expect((await POST(signInRequest())).status).toBe(401);
      expect((await POST(signInRequest("198.51.100.10"))).status).toBe(401);
      expect((await POST(signInRequest("198.51.100.11"))).status).toBe(401);
      expect((await POST(signInRequest("198.51.100.12"))).status).toBe(429);
    },
  );

  it("limits two clients independently behind trusted proxy hops", async () => {
    const { POST } = await loadAuthRoute(" 192.0.2.10, 2001:db8:20::/64 ");
    const clientOne = "198.51.100.10, 192.0.2.10, 2001:db8:20::2";
    const clientTwo = "2001:db8:30::1, 192.0.2.10, 2001:db8:20::2";

    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await POST(signInRequest(clientOne))).status).toBe(401);
    }
    expect((await POST(signInRequest(clientOne))).status).toBe(429);

    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await POST(signInRequest(clientTwo))).status).toBe(401);
    }
    expect((await POST(signInRequest(clientTwo))).status).toBe(429);
  });

  it.each([
    "192.0.2.10, proxy.example.test",
    "192.0.2.10,",
    "192.0.2.0/33",
    "2001:db8:20::/129",
    "::ffff:192.0.2.10/120",
    "192.0.2.10/24/24",
    "0.0.0.0/0",
    "::/0",
  ])(
    "rejects invalid TRUSTED_PROXIES=%j before handling requests",
    async (value) => {
      await expect(loadAuthRoute(value)).rejects.toThrow("TRUSTED_PROXIES");
    },
  );
});
