import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionMock, updateUser, upsert } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  updateUser: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: vi.fn() }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth-server", () => ({ auth: { api: { updateUser } } }));
vi.mock("@/lib/demo/ensure", () => ({
  resetDemoOrg: vi.fn(),
  isDemoModeEnabled: () => false,
}));
vi.mock("@/lib/actions/user-preferences", () => ({
  upsertUserPreferences: upsert,
}));

import { updateProfile } from "@/app/(app)/settings/account/actions";
import { updateAppearanceSettings } from "@/app/(app)/settings/appearance/actions";
import { updateGeneralSettings } from "@/app/(app)/settings/general/actions";

const REFUSED = { success: false, error: "forbidden" };

describe("self-service settings actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: "o1" },
      role: "nobody",
    });
  });

  it.each([
    ["updateProfile", updateProfile],
    ["updateAppearanceSettings", updateAppearanceSettings],
    ["updateGeneralSettings", updateGeneralSettings],
  ])("%s returns the forbidden result and writes nothing", async (_n, fn) => {
    const form = new FormData();
    form.set("name", "Ada");
    expect(await fn(form)).toEqual(REFUSED);
    expect(updateUser).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });
});
