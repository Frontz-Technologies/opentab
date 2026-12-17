import { beforeEach, describe, expect, it, vi } from "vitest";

const { begin, fakeClient } = vi.hoisted(() => {
  const tx = vi.fn(async () => []);
  const begin = vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx));
  return { begin, fakeClient: { begin } };
});

vi.mock("@opentab/db", () => ({ createLockClient: () => fakeClient }));

import { NestedOrgLockError, withOrgLock } from "@/lib/documents/lock";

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

  it("rejects a nested call for a different org before taking a lock", async () => {
    const failure = await withOrgLock("org-a", () =>
      withOrgLock("org-b", async () => "inner"),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(NestedOrgLockError);
    expect((failure as Error).message).not.toMatch(/org-a|org-b/);
    expect(begin).toHaveBeenCalledTimes(1);
  });

  it("rejects a -> b -> a at the b step", async () => {
    await expect(
      withOrgLock("org-a", () =>
        withOrgLock("org-b", () => withOrgLock("org-a", async () => "inner")),
      ),
    ).rejects.toBeInstanceOf(NestedOrgLockError);

    expect(begin).toHaveBeenCalledTimes(1);
  });

  it("takes the lock again for a callback that outlives the outer call", async () => {
    let escaped: Promise<string> | undefined;
    let outerReturned!: () => void;
    const returned = new Promise<void>((resolve) => {
      outerReturned = resolve;
    });

    await withOrgLock("org-a", async () => {
      escaped = returned.then(() => withOrgLock("org-a", async () => "late"));
    });

    expect(begin).toHaveBeenCalledTimes(1);
    outerReturned();
    expect(await escaped).toBe("late");
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it("takes its own lock for a call that starts while the outer call commits", async () => {
    let committing!: () => void;
    const callbackDone = new Promise<void>((resolve) => {
      committing = resolve;
    });
    let finishCommit!: () => void;
    const commitHeld = new Promise<void>((resolve) => {
      finishCommit = resolve;
    });
    begin.mockImplementationOnce(async (cb) => {
      const result = await cb(vi.fn(async () => []));
      committing();
      await commitHeld;
      return result;
    });

    let escaped: Promise<string> | undefined;

    await withOrgLock("org-a", async () => {
      escaped = callbackDone.then(() => {
        const late = withOrgLock("org-a", async () => "late");
        finishCommit();
        return late;
      });
    });

    expect(await escaped).toBe("late");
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
