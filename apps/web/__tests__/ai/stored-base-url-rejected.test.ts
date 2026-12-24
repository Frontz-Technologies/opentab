import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { isStoredBaseUrlRejected } from "@/lib/ai/settings";

const ENVS = [
  "AI_API_KEY",
  "OPENROUTER_API_KEY",
  "AI_BASE_URL",
  "AI_ALLOW_PRIVATE_BASE_URL",
] as const;

// IP literals only, so no DNS lookup happens.
describe("isStoredBaseUrlRejected", () => {
  beforeEach(() => {
    for (const k of ENVS) delete process.env[k];
  });
  afterEach(() => {
    for (const k of ENVS) delete process.env[k];
  });

  it("is false when nothing is stored", async () => {
    expect(await isStoredBaseUrlRejected("org-1", null)).toBe(false);
  });

  it("is true for a saved private URL once the opt-in is off", async () => {
    expect(
      await isStoredBaseUrlRejected("org-1", "http://192.168.1.5/v1"),
    ).toBe(true);
  });

  it("is false for the same URL while the opt-in is on", async () => {
    process.env.AI_ALLOW_PRIVATE_BASE_URL = "true";
    expect(
      await isStoredBaseUrlRejected("org-1", "http://192.168.1.5/v1"),
    ).toBe(false);
  });

  it("is false when the deployment controls the endpoint", async () => {
    process.env.AI_API_KEY = "deployment-key";
    expect(
      await isStoredBaseUrlRejected("org-1", "http://192.168.1.5/v1"),
    ).toBe(false);
  });
});
