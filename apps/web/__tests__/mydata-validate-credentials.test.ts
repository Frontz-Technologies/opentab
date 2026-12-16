import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { randomBytes } from "crypto";

const { safeFetch } = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock("@/lib/net-safety", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/net-safety")>()),
  safeFetch,
}));

beforeAll(() => {
  if (!process.env.ENCRYPTION_KEY) {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString("hex");
  }
});

afterEach(() => {
  safeFetch.mockReset();
});

const { AllowlistError, SafeFetchError } = await import("@/lib/net-safety");
const { encryptField } = await import("../lib/country/crypto");
const { MydataIntegration: mydata } =
  await import("../lib/country/providers/gr/integrations/mydata");

function encryptedCreds() {
  return {
    aadeUserId: "test-user",
    subscriptionKey: encryptField("fake-key"),
    environment: "sandbox",
  };
}

function mockFetchResponse(status: number, body = "") {
  safeFetch.mockResolvedValue({
    status,
    headers: {},
    body: Buffer.from(body),
    url: "https://example.test/",
  });
}

describe("mydata validateCredentials", () => {
  it("returns ok:false when AADE returns 400 with fake creds", async () => {
    mockFetchResponse(
      400,
      "<Response><StatusCode>Invalid subscription</StatusCode></Response>",
    );

    const result = await mydata.validateCredentials!(encryptedCreds(), {
      orgId: "test-org",
    });

    expect(result.ok).toBe(false);
  });

  it("returns ok:false with 'Invalid credentials' on 401", async () => {
    mockFetchResponse(401);

    const result = await mydata.validateCredentials!(encryptedCreds(), {
      orgId: "test-org",
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toContain("Invalid credentials");
  });

  it("returns ok:false with 'Invalid credentials' on 403", async () => {
    mockFetchResponse(403);

    const result = await mydata.validateCredentials!(encryptedCreds(), {
      orgId: "test-org",
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toContain("Invalid credentials");
  });

  it.each([
    [new Error("getaddrinfo ENOTFOUND fake.test"), "transport:network"],
    [new SafeFetchError("Response too large"), "transport:too_large"],
    [new SafeFetchError("Request timed out"), "transport:timeout"],
    [new SafeFetchError("Too many redirects"), "transport:redirect"],
    [new AllowlistError("bad list"), "transport:setup"],
  ])("returns a fixed code for %s", async (failure, code) => {
    safeFetch.mockRejectedValue(failure);

    const result = await mydata.validateCredentials!(encryptedCreds(), {
      orgId: "test-org",
    });

    expect(result).toEqual({ ok: false, errors: [code] });
  });

  it("returns ok:true on HTTP 200", async () => {
    mockFetchResponse(
      200,
      '<?xml version="1.0" encoding="UTF-8"?><ResponseDoc></ResponseDoc>',
    );

    const result = await mydata.validateCredentials!(encryptedCreds(), {
      orgId: "test-org",
    });

    expect(result.ok).toBe(true);
  });

  it("calls with no redirects, the allowlist flag and the long timeout", async () => {
    mockFetchResponse(200);

    await mydata.validateCredentials!(encryptedCreds(), { orgId: "test-org" });

    expect(safeFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        maxRedirects: 0,
        allowListedHosts: true,
        timeoutMs: 300_000,
        maxBytes: 16 * 1024 * 1024,
      }),
    );
  });

  it("returns ok:false when aadeUserId is missing", async () => {
    const result = await mydata.validateCredentials!(
      {
        aadeUserId: "",
        subscriptionKey: encryptField("k"),
        environment: "sandbox",
      },
      { orgId: "test-org" },
    );

    expect(result.ok).toBe(false);
  });
});
