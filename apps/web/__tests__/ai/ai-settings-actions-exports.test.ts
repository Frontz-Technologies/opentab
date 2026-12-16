import { describe, it, expect, vi } from "vitest";

// Every export of a "use server" file is callable from the browser, so the
// settings readers (which can return the decrypted API key) live in
// `lib/ai/settings.ts`. This test keeps them from being re-exported here.

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import * as actions from "@/lib/actions/ai-settings";

describe("lib/actions/ai-settings exports", () => {
  it("exports only the admin-gated actions", () => {
    expect(Object.keys(actions).sort()).toEqual([
      "checkModelCapabilities",
      "deleteApiKey",
      "testAiConnection",
      "updateAiSettings",
    ]);
  });

  it("does not export any settings reader", () => {
    for (const name of [
      "getAiSettings",
      "getAiSettingsSecret",
      "getAiSettingsRow",
      "getModelCapabilities",
      "isReceiptExtractionEnabled",
      "isAiChatEnabled",
    ]) {
      expect(name in actions).toBe(false);
    }
  });
});

describe("lib/ai/settings", () => {
  it("is not a server actions module", async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(
      new URL("../../lib/ai/settings.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/^\s*["']use server["']/m);
    expect(source).toMatch(/^import "server-only";/m);
  });
});
