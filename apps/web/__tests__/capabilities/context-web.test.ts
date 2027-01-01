import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));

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

import { contextForAgent, contextForWeb } from "@/lib/web-context";

describe("contextForWeb", () => {
  beforeEach(() => {
    memo.store.clear();
    getSession.mockReset();
    getSession.mockResolvedValue({
      user: { id: "u1", locale: "el" },
      org: {
        id: "o1",
        countryCode: "GR",
        defaultCurrency: "EUR",
        timeZone: "Europe/Athens",
      },
      role: "admin",
    });
  });

  it("takes org, locale and the company's zone from the session", async () => {
    const ctx = await contextForWeb();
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
  });
});
