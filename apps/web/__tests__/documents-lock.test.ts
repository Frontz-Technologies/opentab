import { describe, it, expect, beforeEach, vi } from "vitest";

const { beginMock, queries } = vi.hoisted(() => ({
  beginMock: vi.fn(),
  queries: [] as unknown[][],
}));

vi.mock("@opentab/db", () => ({
  createLockClient: vi.fn(() => ({ begin: beginMock })),
}));

import { OrgLockTimeoutError, withOrgLock } from "@/lib/documents/lock";

/** A fake transaction: records the lock query, then runs the callback. */
function runBegin() {
  beginMock.mockImplementation(
    async (cb: (tx: unknown) => Promise<unknown>) => {
      const tx = (strings: TemplateStringsArray, ...values: unknown[]) => {
        queries.push([strings.join("?"), ...values]);
        return Promise.resolve([]);
      };
      return cb(tx);
    },
  );
}

describe("withOrgLock", () => {
  beforeEach(() => {
    beginMock.mockReset();
    queries.length = 0;
  });

  it("takes the org's advisory lock, then runs fn and returns its result", async () => {
    runBegin();
    const result = await withOrgLock("org-1", async () => {
      expect(queries).toHaveLength(1);
      return 42;
    });

    expect(result).toBe(42);
    expect(queries[0][0]).toContain("pg_advisory_xact_lock");
    expect(queries[0][1]).toBe("documents:org-1");
  });

  it("creates the client on first use, once, not at import", async () => {
    runBegin();
    vi.resetModules();
    const fresh = await import("@/lib/documents/lock");
    const { createLockClient: create } = await import("@opentab/db");
    vi.mocked(create).mockClear();
    expect(create).not.toHaveBeenCalled();

    await fresh.withOrgLock("org-1", async () => 1);
    await fresh.withOrgLock("org-2", async () => 2);

    expect(create).toHaveBeenCalledTimes(1);
  });

  it("passes fn's error through unchanged", async () => {
    runBegin();
    await expect(
      withOrgLock("org-1", async () => {
        throw new Error("draft failed");
      }),
    ).rejects.toThrow("draft failed");
  });

  it.each([
    ["queue timeout", { code: "QUEUE_TIMEOUT" }],
    ["lock timeout", { code: "55P03" }],
  ])(
    "gives the same clear error on a %s, without running fn",
    async (_n, err) => {
      beginMock.mockRejectedValue(err);
      const fn = vi.fn(async () => 1);

      const failure = await withOrgLock("org-1", fn).catch((e) => e);

      expect(failure).toBeInstanceOf(OrgLockTimeoutError);
      expect(failure.message).not.toMatch(/55P03|QUEUE_TIMEOUT|select|org-1/);
      expect(fn).not.toHaveBeenCalled();
    },
  );

  it("does not hide an unrelated error after fn started", async () => {
    beginMock.mockImplementation(
      async (cb: (tx: unknown) => Promise<unknown>) => {
        await cb(() => Promise.resolve([]));
        throw { code: "55P03" };
      },
    );

    await expect(
      withOrgLock("org-1", async () => 1),
    ).rejects.not.toBeInstanceOf(OrgLockTimeoutError);
  });
});
