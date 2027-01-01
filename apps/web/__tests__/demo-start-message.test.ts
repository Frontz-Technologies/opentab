import { describe, expect, it, vi } from "vitest";

const ensure = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({}));
vi.mock("@/lib/auth-server", () => ({ auth }));
vi.mock("@/lib/demo", () => ({
  ensureDemoAccount: ensure,
  isDemoModeEnabled: () => true,
}));

import { getDemoCredentialsAction } from "../app/(auth)/login/actions";

describe("getDemoCredentialsAction", () => {
  it("says the demo is unavailable when it cannot start", async () => {
    ensure.mockRejectedValueOnce(new Error("its address is taken"));
    await expect(getDemoCredentialsAction()).resolves.toEqual({
      unavailable: true,
    });
    expect(ensure).toHaveBeenCalledWith(auth);
  });
});
