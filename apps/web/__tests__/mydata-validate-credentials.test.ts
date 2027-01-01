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
const { encryptField } = await import("../lib/security/crypto");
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

    expect(result).toEqual({ ok: false, errors: ["service_error"] });
  });

  it("returns ok:false with invalid_credentials on 401", async () => {
    mockFetchResponse(401);

    const result = await mydata.validateCredentials!(encryptedCreds(), {
      orgId: "test-org",
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(["invalid_credentials"]);
  });

  it("returns ok:false with invalid_credentials on 403", async () => {
    mockFetchResponse(403);

    const result = await mydata.validateCredentials!(encryptedCreds(), {
      orgId: "test-org",
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(["invalid_credentials"]);
  });

  it.each([
    [new Error("getaddrinfo ENOTFOUND fake.test"), "unreachable"],
    [new SafeFetchError("Response too large"), "unreachable"],
    [new SafeFetchError("Request timed out"), "unreachable"],
    [new SafeFetchError("Too many redirects"), "unreachable"],
    [new AllowlistError("bad list"), "unreachable"],
  ])("returns a fixed code for %s", async (failure, code) => {
    safeFetch.mockRejectedValue(failure);

    const result = await mydata.validateCredentials!(encryptedCreds(), {
      orgId: "test-org",
    });

    expect(result).toEqual({ ok: false, errors: [code] });
  });

  it("returns decrypt_failed for a stored login that cannot be read", async () => {
    const result = await mydata.validateCredentials!(
      {
        subscriptionKey: "bad:text:here",
        aadeUserId: "u",
        environment: "sandbox",
      },
      { orgId: "test-org" },
    );

    expect(result).toEqual({ ok: false, errors: ["decrypt_failed"] });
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
