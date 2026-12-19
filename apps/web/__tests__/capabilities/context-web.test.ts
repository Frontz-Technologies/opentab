import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const limit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit }) }) }) },
}));

import { contextForWeb } from "@/lib/capabilities";

describe("contextForWeb", () => {
  beforeEach(() => {
    getSession.mockReset();
    limit.mockReset();
    getSession.mockResolvedValue({
      user: { id: "u1", locale: "el" },
      org: { id: "o1", countryCode: "GR", defaultCurrency: "EUR" },
      role: "admin",
    });
    limit.mockResolvedValue([{ timezone: "UTC" }]);
  });

  it("takes org and locale from the session and reads only the user's zone", async () => {
    const ctx = await contextForWeb();
    expect(limit).toHaveBeenCalledTimes(1);
    expect(ctx.principal).toEqual({ orgId: "o1", userId: "u1", role: "admin" });
    expect(ctx.org).toEqual({
      countryCode: "GR",
      baseCurrency: "EUR",
      timeZone: "Europe/Athens",
      locale: "el",
    });
  });
});
