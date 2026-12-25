import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { assertPublicAddress, UnsafeAddressError } = vi.hoisted(() => {
  class UnsafeAddressError extends Error {}
  const assertPublicAddress = vi.fn();
  return { assertPublicAddress, UnsafeAddressError };
});

vi.mock("@/lib/net-safety", () => ({
  assertPublicAddress,
  UnsafeAddressError,
}));

import { validateAiBaseUrl, isPrivateBaseUrlAllowed } from "@/lib/ai/base-url";

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("validateAiBaseUrl lookups", () => {
  it("says timeout for a lookup that waited too long, invalid for other errors", async () => {
    const opts = { orgId: "org-1", allowPrivate: false };
    assertPublicAddress.mockRejectedValueOnce(
      Object.assign(new Error("slow"), { code: "ETIMEDOUT" }),
    );
    expect(
      await validateAiBaseUrl("https://slow.example.com/v1", opts),
    ).toEqual({ ok: false, reason: "timeout" });
    assertPublicAddress.mockRejectedValueOnce(
      Object.assign(new Error("gone"), { code: "ENOTFOUND" }),
    );
    expect(
      await validateAiBaseUrl("https://gone.example.com/v1", opts),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("validateAiBaseUrl", () => {
  it("resolves a public https URL and strips trailing slash", async () => {
    assertPublicAddress.mockResolvedValue(undefined);

    const result = await validateAiBaseUrl("https://api.example.com/v1/", {
      orgId: "org-1",
      allowPrivate: false,
    });

    expect(result).toEqual({ ok: true, url: "https://api.example.com/v1" });
    expect(assertPublicAddress).toHaveBeenCalledWith("api.example.com", {
      allowPrivate: false,
      lookupKey: "org-1",
    });
  });

  it("returns origin-only URL when path is just /", async () => {
    assertPublicAddress.mockResolvedValue(undefined);

    const result = await validateAiBaseUrl("https://api.example.com", {
      orgId: "org-1",
      allowPrivate: false,
    });

    expect(result).toEqual({ ok: true, url: "https://api.example.com" });
  });

  it.each([
    "not a url",
    "",
    "https://api.example.com/v1?x=1",
    "https://api.example.com/v1#frag",
    "https://api.example.com/v1?",
  ])("rejects %j as invalid", async (raw) => {
    const result = await validateAiBaseUrl(raw, {
      orgId: "org-1",
      allowPrivate: false,
    });

    expect(result).toEqual({ ok: false, reason: "invalid" });
    expect(assertPublicAddress).not.toHaveBeenCalled();
  });

  it.each([
    ["http://api.example.com/v1", false],
    ["ftp://x.example.com", false],
    ["ftp://x.example.com", true],
  ] as const)("rejects %s as scheme (allowPrivate=%s)", async (raw, allow) => {
    const result = await validateAiBaseUrl(raw, {
      orgId: "org-1",
      allowPrivate: allow,
    });

    expect(result).toEqual({ ok: false, reason: "scheme" });
  });

  it("rejects URLs with credentials", async () => {
    const result = await validateAiBaseUrl(
      "https://user:pw@api.example.com/v1",
      { orgId: "org-1", allowPrivate: false },
    );

    expect(result).toEqual({ ok: false, reason: "credentials" });
  });

  it("maps an UnsafeAddressError to private", async () => {
    assertPublicAddress.mockRejectedValue(new UnsafeAddressError("private"));

    const result = await validateAiBaseUrl("https://api.example.com/v1", {
      orgId: "org-1",
      allowPrivate: false,
    });

    expect(result).toEqual({ ok: false, reason: "private" });
  });

  it("maps any other address failure to invalid", async () => {
    assertPublicAddress.mockRejectedValue(new Error("dns failure"));

    const result = await validateAiBaseUrl("https://api.example.com/v1", {
      orgId: "org-1",
      allowPrivate: false,
    });

    expect(result).toEqual({ ok: false, reason: "invalid" });
  });

  it.each(["http://192.168.1.5:8080/v1", "https://10.0.0.1/v1"])(
    "accepts %s when allowPrivate, checking the address in private mode",
    async (raw) => {
      assertPublicAddress.mockResolvedValue(undefined);
      const result = await validateAiBaseUrl(raw, {
        orgId: "org-1",
        allowPrivate: true,
      });

      expect(result).toEqual({ ok: true, url: raw });
      expect(assertPublicAddress).toHaveBeenCalledWith(expect.any(String), {
        allowPrivate: true,
        lookupKey: "org-1",
      });
    },
  );

  it("still rejects a blocked address (link-local, metadata) when allowPrivate", async () => {
    assertPublicAddress.mockRejectedValue(new UnsafeAddressError("blocked"));

    const result = await validateAiBaseUrl("http://169.254.169.254/v1", {
      orgId: "org-1",
      allowPrivate: true,
    });

    expect(result).toEqual({ ok: false, reason: "private" });
  });
});

describe("validateAiBaseUrl native hosts", () => {
  beforeEach(() => assertPublicAddress.mockResolvedValue(undefined));

  it.each([
    "https://api.anthropic.com",
    "https://api.openai.com/v2",
    "https://generativelanguage.googleapis.com/v1",
  ])("refuses %s: a maker's host with the wrong path", async (url) => {
    await expect(
      validateAiBaseUrl(url, { allowPrivate: false, orgId: "o" }),
    ).resolves.toEqual({ ok: false, reason: "native_path" });
    expect(assertPublicAddress).not.toHaveBeenCalled();
  });

  it.each([
    "https://api.anthropic.com/v1",
    "https://generativelanguage.googleapis.com/v1beta/openai",
    "https://api.mistral.ai/v1",
  ])("accepts %s", async (url) => {
    await expect(
      validateAiBaseUrl(url, { allowPrivate: false, orgId: "o" }),
    ).resolves.toMatchObject({ ok: true });
  });
});

describe("isPrivateBaseUrlAllowed", () => {
  it.each([
    ["true", true],
    ["TRUE", false],
    ["1", false],
    ["yes", false],
    ["", false],
  ])("AI_ALLOW_PRIVATE_BASE_URL=%j gives %s", (value, expected) => {
    vi.stubEnv("AI_ALLOW_PRIVATE_BASE_URL", value);

    expect(isPrivateBaseUrlAllowed()).toBe(expected);
  });

  it("is false when unset", () => {
    delete process.env.AI_ALLOW_PRIVATE_BASE_URL;

    expect(isPrivateBaseUrlAllowed()).toBe(false);
  });
});
