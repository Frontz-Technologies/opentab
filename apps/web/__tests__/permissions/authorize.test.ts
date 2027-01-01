import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));

import { authorize, getPrincipalContext } from "@/lib/authorize";

function session(role: string, isDemo?: boolean) {
  return { user: { id: "u1", isDemo }, org: { id: "o1" }, role };
}

describe("authorize", () => {
  beforeEach(() => getSession.mockReset());

  it("returns the principal for a role that has the permission", async () => {
    getSession.mockResolvedValue(session("member"));
    await expect(authorize("books.write")).resolves.toEqual({
      orgId: "o1",
      userId: "u1",
      role: "member",
      demo: false,
    });
  });

  it("marks the principal of the shared demo account", async () => {
    getSession.mockResolvedValue(session("member", true));
    await expect(authorize("books.write")).resolves.toMatchObject({
      demo: true,
    });
  });

  it("returns null for a role that lacks it", async () => {
    getSession.mockResolvedValue(session("accountant"));
    await expect(authorize("books.write")).resolves.toBeNull();
    getSession.mockResolvedValue(session("member"));
    await expect(authorize("settings.manage")).resolves.toBeNull();
  });

  it("throws with no session", async () => {
    getSession.mockResolvedValue(null);
    await expect(authorize("books.read")).rejects.toThrow("Unauthorized");
  });

  it("builds a principal without a session field", async () => {
    getSession.mockResolvedValue(session("owner"));
    const principal = await authorize("account.manage");
    expect(Object.keys(principal!).sort()).toEqual([
      "demo",
      "orgId",
      "role",
      "userId",
    ]);
  });
});

describe("getPrincipalContext", () => {
  beforeEach(() => getSession.mockReset());

  it("returns the principal with the session's org and locale facts", async () => {
    getSession.mockResolvedValue({
      user: { id: "u1", locale: "el" },
      org: {
        id: "o1",
        countryCode: "GR",
        defaultCurrency: "EUR",
        timeZone: "Europe/Athens",
      },
      role: "member",
    });
    await expect(getPrincipalContext()).resolves.toEqual({
      principal: { orgId: "o1", userId: "u1", role: "member", demo: false },
      countryCode: "GR",
      timeZone: "Europe/Athens",
      baseCurrency: "EUR",
      locale: "el",
    });
  });

  it("throws with no session", async () => {
    getSession.mockResolvedValue(null);
    await expect(getPrincipalContext()).rejects.toThrow("Unauthorized");
  });
});
