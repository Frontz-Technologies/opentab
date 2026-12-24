import { describe, it, expect, vi } from "vitest";

const { assertPublicAddress } = vi.hoisted(() => ({
  assertPublicAddress: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/net-safety", () => ({
  assertPublicAddress,
  UnsafeAddressError: class UnsafeAddressError extends Error {},
}));

import { isStoredBaseUrlRejected } from "@/lib/ai/settings";

describe("isStoredBaseUrlRejected", () => {
  it("is false when the host name was not looked up in time", async () => {
    assertPublicAddress.mockRejectedValue(
      Object.assign(new Error("slow"), { code: "ETIMEDOUT" }),
    );
    expect(
      await isStoredBaseUrlRejected("org-1", "https://slow.example.com/v1"),
    ).toBe(false);
    expect(assertPublicAddress).toHaveBeenCalledWith(
      "slow.example.com",
      expect.objectContaining({ lookupKey: "org-1" }),
    );
  });
});
