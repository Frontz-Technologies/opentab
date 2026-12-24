import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));

vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));
vi.mock("@/lib/db", () => ({ db: {} }));

import { getAiSettingsSecretResult, isStoredBaseUrlRejected } from "@/lib/ai";
import { validateAiBaseUrl } from "@/lib/ai/base-url";
import { assertPublicAddress, safeFetch } from "@/lib/net-safety";

// A resolver that answers "try again later" (EAI_AGAIN) before our own wait
// limit is the same case as a name that is too slow: one code for every caller.

const URL_ = "https://llm.example.com/v1";
const again = () =>
  Object.assign(new Error("getaddrinfo EAI_AGAIN"), { code: "EAI_AGAIN" });

beforeEach(() => {
  lookupMock.mockReset();
});
afterEach(() => {
  delete process.env.AI_API_KEY;
  delete process.env.AI_BASE_URL;
  delete process.env.AI_MODEL_EXTRACTION;
});

describe("a lookup that fails with EAI_AGAIN", () => {
  it("ends with the code ETIMEDOUT, and ENOTFOUND stays as it is", async () => {
    lookupMock.mockRejectedValueOnce(again());
    await expect(
      assertPublicAddress("slow.example.com", { lookupKey: "org-a" }),
    ).rejects.toMatchObject({ code: "ETIMEDOUT" });

    lookupMock.mockRejectedValueOnce(
      Object.assign(new Error("not found"), { code: "ENOTFOUND" }),
    );
    await expect(
      assertPublicAddress("gone.example.com", { lookupKey: "org-a" }),
    ).rejects.toMatchObject({ code: "ENOTFOUND" });
  });

  it("makes safeFetch report that the request timed out", async () => {
    lookupMock.mockRejectedValue(again());
    await expect(
      safeFetch("https://slow.example.com/x", { lookupKey: "org-a" }),
    ).rejects.toThrow("Request timed out");
  });

  it("makes the AI base URL check answer timeout, not invalid", async () => {
    lookupMock.mockRejectedValue(again());
    expect(
      await validateAiBaseUrl(URL_, { allowPrivate: false, orgId: "org-a" }),
    ).toEqual({ ok: false, reason: "timeout" });
  });

  it("gives the AI test the timeout reason, not a rejected address", async () => {
    process.env.AI_API_KEY = "k";
    process.env.AI_BASE_URL = URL_;
    process.env.AI_MODEL_EXTRACTION = "m";
    lookupMock.mockRejectedValue(again());
    expect(await getAiSettingsSecretResult("org-a", "extraction")).toEqual({
      ok: false,
      reason: "base_url_timeout",
    });
  });

  it("does not raise the notice for a stored address", async () => {
    lookupMock.mockRejectedValue(again());
    expect(await isStoredBaseUrlRejected("org-a", URL_)).toBe(false);
  });
});
