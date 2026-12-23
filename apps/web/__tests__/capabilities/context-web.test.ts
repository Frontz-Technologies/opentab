import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const limit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit }) }) }) },
}));

const memo = vi.hoisted(() => ({ store: new Map<string, unknown>() }));
vi.mock("react", async (importActual) => {
  const actual = await importActual<typeof import("react")>();
  return {
    ...actual,
    cache:
      <A extends unknown[], R>(fn: (...args: A) => R) =>
      (...args: A): R => {
        const key = JSON.stringify(args);
        if (!memo.store.has(key)) memo.store.set(key, fn(...args));
        return memo.store.get(key) as R;
      },
  };
});

import { contextForAgent, contextForWeb } from "@/lib/capabilities";

describe("contextForWeb", () => {
  beforeEach(() => {
    memo.store.clear();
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
    expect(ctx.principal).toEqual({
      orgId: "o1",
      userId: "u1",
      role: "admin",
      demo: false,
    });
    expect(ctx.org).toEqual({
      countryCode: "GR",
      baseCurrency: "EUR",
      timeZone: "Europe/Athens",
      locale: "el",
    });
  });

  it("reads the session once for a request", async () => {
    await contextForWeb();
    await contextForWeb();
    await contextForAgent({ threadId: null });
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(limit).toHaveBeenCalledTimes(1);
  });
});
