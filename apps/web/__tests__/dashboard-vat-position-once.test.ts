import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ExecutionContext } from "@/lib/capabilities";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));

// React's request cache only works while a server component renders; stand in
// for it with a memo that lasts until `reset`.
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
vi.mock("@/lib/capabilities", () => ({ execute }));

import { getVatPositionOnce } from "@/lib/dashboard-widgets";

const ctx = (orgId: string) =>
  ({ principal: { orgId } }) as unknown as ExecutionContext;

describe("getVatPositionOnce", () => {
  beforeEach(() => {
    memo.store.clear();
    execute.mockReset();
    execute.mockResolvedValue({ ok: true, data: { status: "ok" } });
  });

  it("runs the tool once when the widget and the insight both ask", async () => {
    const [a, b] = await Promise.all([
      getVatPositionOnce(ctx("org-a"), "current"),
      getVatPositionOnce(ctx("org-a"), "current"),
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it("keeps the two periods and two organisations apart", async () => {
    await getVatPositionOnce(ctx("org-a"), "current");
    await getVatPositionOnce(ctx("org-a"), "previous");
    await getVatPositionOnce(ctx("org-b"), "current");
    expect(execute).toHaveBeenCalledTimes(3);
    expect(execute.mock.calls.map((c) => c[1])).toEqual([
      { which: "current" },
      { which: "previous" },
      { which: "current" },
    ]);
  });

  it("gives every caller the same failure", async () => {
    execute.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "boom" },
    });
    const results = await Promise.allSettled([
      getVatPositionOnce(ctx("org-a"), "current"),
      getVatPositionOnce(ctx("org-a"), "current"),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
