import { beforeEach, describe, expect, it, vi } from "vitest";

const { begin, fakeClient } = vi.hoisted(() => {
  const tx = vi.fn(async () => []);
  const begin = vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx));
  return { begin, fakeClient: { begin } };
});

vi.mock("@opentab/db", () => ({ createLockClient: () => fakeClient }));

import { withOrgLock } from "@/lib/documents/lock";

describe("withOrgLock re-entrancy", () => {
  beforeEach(() => {
    begin.mockClear();
    process.env.DATABASE_URL = "postgres://test";
  });

  it("reuses the lock for a nested call on the same org", async () => {
    const result = await withOrgLock("org-a", () =>
      withOrgLock("org-a", async () => "inner"),
    );

    expect(result).toBe("inner");
    expect(begin).toHaveBeenCalledTimes(1);
  });

  it("takes a separate lock for a nested call on a different org", async () => {
    const result = await withOrgLock("org-a", () =>
      withOrgLock("org-b", async () => "inner"),
    );

    expect(result).toBe("inner");
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it("reuses the outer lock when a -> b -> a nests", async () => {
    const result = await withOrgLock("org-a", () =>
      withOrgLock("org-b", () => withOrgLock("org-a", async () => "inner")),
    );

    expect(result).toBe("inner");
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it("propagates a callback error and clears the stored lock", async () => {
    const failure = new Error("ingest failed");

    await expect(
      withOrgLock("org-a", async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    begin.mockClear();
    await withOrgLock("org-a", async () => "after");

    expect(begin).toHaveBeenCalledTimes(1);
  });

  it("propagates a nested same-org error through the outer call unchanged", async () => {
    const failure = new Error("nested ingest failed");

    await expect(
      withOrgLock("org-a", () =>
        withOrgLock("org-a", async () => {
          throw failure;
        }),
      ),
    ).rejects.toBe(failure);
  });

  it("does not treat parallel calls for one org as nested", async () => {
    const results = await Promise.all([
      withOrgLock("org-a", async () => "a"),
      withOrgLock("org-a", async () => "b"),
    ]);

    expect(results).toEqual(["a", "b"]);
    expect(begin).toHaveBeenCalledTimes(2);
  });
});
