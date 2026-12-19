import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));

import {
  authorize,
  ForbiddenError,
  getPrincipal,
  getPrincipalContext,
} from "@/lib/permissions";

function session(role: string) {
  return { user: { id: "u1" }, org: { id: "o1" }, role };
}

describe("authorize", () => {
  beforeEach(() => getSession.mockReset());

  it("returns the principal for a role that has the permission", async () => {
    getSession.mockResolvedValue(session("member"));
    await expect(authorize("books.write")).resolves.toEqual({
      orgId: "o1",
      userId: "u1",
      role: "member",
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
    expect(Object.keys(principal!).sort()).toEqual(["orgId", "role", "userId"]);
  });
});

describe("getPrincipal", () => {
  beforeEach(() => getSession.mockReset());

  it("returns the principal whatever the role", async () => {
    getSession.mockResolvedValue(session("accountant"));
    await expect(getPrincipal()).resolves.toEqual({
      orgId: "o1",
      userId: "u1",
      role: "accountant",
    });
  });

  it("throws with no session", async () => {
    getSession.mockResolvedValue(null);
    await expect(getPrincipal()).rejects.toThrow("Unauthorized");
  });
});

describe("ForbiddenError", () => {
  it("carries the code and message the walker and screens read", () => {
    const err = new ForbiddenError();
    expect(err.code).toBe("forbidden");
    expect(err.message).toBe("Forbidden");
  });
});

describe("getPrincipalContext", () => {
  beforeEach(() => getSession.mockReset());

  it("returns the principal with the session's org and locale facts", async () => {
    getSession.mockResolvedValue({
      user: { id: "u1", locale: "el" },
      org: { id: "o1", countryCode: "GR", defaultCurrency: "EUR" },
      role: "member",
    });
    await expect(getPrincipalContext()).resolves.toEqual({
      principal: { orgId: "o1", userId: "u1", role: "member" },
      countryCode: "GR",
      baseCurrency: "EUR",
      locale: "el",
    });
  });

  it("throws with no session", async () => {
    getSession.mockResolvedValue(null);
    await expect(getPrincipalContext()).rejects.toThrow("Unauthorized");
  });
});
