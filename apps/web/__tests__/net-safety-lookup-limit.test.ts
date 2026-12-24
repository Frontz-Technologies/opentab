import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));

vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

import { fetchPdf } from "@/lib/document-fetch";
import { withMailboxClient } from "@/lib/mailbox/connect";
import { recordLookupKeys } from "./helpers/lookup-keys";
import { defaultHostDeps } from "@/lib/country/default-host-deps";
import {
  assertPublicAddresses,
  OPERATOR_LOOKUPS,
  safeFetch,
  SafeFetchError,
} from "@/lib/net-safety";
import {
  createLookupLimiter,
  lookupLimits,
} from "@/lib/net-safety/lookup-limit";

const LIMITER_KEY = Symbol.for("opentab.net-safety.lookup-limiter");
const PUBLIC = [{ address: "93.184.216.34", family: 4 }];

/** Lookups that do not answer on their own; the test ends them at the end. */
const stuck: Array<() => void> = [];

/** Names starting with "stuck" wait, any other name answers at once. */
function holdStuckNames() {
  lookupMock.mockImplementation((host: string) =>
    host.startsWith("stuck")
      ? new Promise((resolve) => {
          stuck.push(() => resolve(PUBLIC));
        })
      : Promise.resolve(PUBLIC),
  );
}

/** One turn of the event loop: every lookup that may start has started. */
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

function endStuck() {
  for (const end of stuck.splice(0)) end();
}

const savedThreads = process.env.UV_THREADPOOL_SIZE;

function forgetLimiter() {
  delete (globalThis as Record<symbol, unknown>)[LIMITER_KEY];
}

beforeEach(() => {
  lookupMock.mockReset();
  // The limiter reads the thread count when it is first used.
  forgetLimiter();
  process.env.UV_THREADPOOL_SIZE = "16";
});

afterEach(() => {
  endStuck();
  vi.useRealTimers();
  forgetLimiter();
  if (savedThreads === undefined) delete process.env.UV_THREADPOOL_SIZE;
  else process.env.UV_THREADPOOL_SIZE = savedThreads;
});

function lookupFor(key: string, host: string) {
  return assertPublicAddresses(host, { lookupKey: key });
}

describe("lookupLimits", () => {
  it.each([
    { env: undefined, total: 1, perKey: 1 },
    { env: "0", total: 1, perKey: 1 },
    { env: "4", total: 1, perKey: 1 },
    { env: "8", total: 2, perKey: 1 },
    { env: "16", total: 6, perKey: 2 },
    { env: "x", total: 1, perKey: 1 },
    { env: "5000", total: 6, perKey: 2 },
  ])(
    "gives total $total and per key $perKey for UV_THREADPOOL_SIZE=$env",
    ({ env, total, perKey }) => {
      expect(lookupLimits(env)).toEqual({ total, perKey });
    },
  );

  it("never lets one key hold the whole total when the total is 4 or more", () => {
    for (const env of ["8", "12", "16", "64", "1024"]) {
      const { total, perKey } = lookupLimits(env);
      if (total >= 4) expect(perKey).toBeLessThan(total);
      else expect(perKey).toBe(1);
    }
  });
});

describe("lookup share per key", () => {
  it("starts at most 2 lookups for one key at once", async () => {
    holdStuckNames();
    for (let i = 0; i < 10; i++) {
      void lookupFor("org-a", `stuck${i}.example.com`).catch(() => undefined);
    }
    await nextTurn();
    expect(lookupMock).toHaveBeenCalledTimes(2);
  });

  it("lets another key start at once while the first is stuck", async () => {
    holdStuckNames();
    for (let i = 0; i < 10; i++) {
      void lookupFor("org-a", `stuck${i}.example.com`).catch(() => undefined);
    }
    await expect(lookupFor("org-b", "b.example.com")).resolves.toEqual(PUBLIC);
  });

  it("never starts more than the total over many keys", async () => {
    holdStuckNames();
    for (let i = 0; i < 20; i++) {
      void lookupFor(`org-${i}`, `stuck${i}.example.com`).catch(
        () => undefined,
      );
    }
    await nextTurn();
    expect(lookupMock).toHaveBeenCalledTimes(lookupLimits("16").total);
  });

  it("runs one lookup at a time with 4 threads", async () => {
    process.env.UV_THREADPOOL_SIZE = "4";
    holdStuckNames();
    void lookupFor("org-a", "stuck1.example.com").catch(() => undefined);
    void lookupFor("org-b", "stuck2.example.com").catch(() => undefined);
    await nextTurn();
    expect(lookupMock).toHaveBeenCalledTimes(1);
  });

  it("answers an IP literal while every slot is taken", async () => {
    holdStuckNames();
    for (let i = 0; i < 20; i++) {
      void lookupFor(`org-${i}`, `stuck${i}.example.com`).catch(
        () => undefined,
      );
    }
    await expect(lookupFor("org-a", "93.184.216.34")).resolves.toEqual(PUBLIC);
  });
});

describe("wait limit", () => {
  it("rejects a stuck lookup with ETIMEDOUT at 8 s, not before", async () => {
    vi.useFakeTimers();
    holdStuckNames();
    let outcome: unknown = "pending";
    void lookupFor("org-a", "stuck.example.com").catch((e) => {
      outcome = e;
    });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toMatchObject({ code: "ETIMEDOUT" });
  });
});

describe("a lookup that waited too long, seen by callers", () => {
  /** Starts `work` with a stuck name and runs the clock past the wait limit. */
  async function pastTheWait<T>(work: () => Promise<T>) {
    vi.useFakeTimers();
    holdStuckNames();
    const result = work().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(8_000);
    return result;
  }

  it("makes safeFetch report that the request timed out", async () => {
    const out = await pastTheWait(() =>
      safeFetch("https://stuck.example.com/x", { lookupKey: "org-a" }),
    );
    expect(out).toMatchObject({ error: expect.any(SafeFetchError) });
    expect((out as { error: Error }).error.message).toBe("Request timed out");
  });

  it("gives myDATA the timeout code", async () => {
    const out = await pastTheWait(() =>
      defaultHostDeps.fetch("https://stuck.example.com/x", {
        allowListedHosts: true,
        hostAllowed: () => true,
      }),
    );
    expect(out).toMatchObject({ error: { code: "timeout" } });
  });

  it("looks myDATA hosts up under the operator key", async () => {
    const keys = recordLookupKeys();
    lookupMock.mockRejectedValue(new Error("ENOTFOUND"));
    await defaultHostDeps
      .fetch("https://mydata.example.com/x", {
        allowListedHosts: true,
        hostAllowed: () => true,
      })
      .catch(() => undefined);
    expect(keys).toEqual([OPERATOR_LOOKUPS]);
  });

  it("gives document fetch a transient timeout", async () => {
    const out = await pastTheWait(() =>
      fetchPdf("https://stuck.example.com/f/a.pdf", safeFetch, "org-a"),
    );
    expect(out).toEqual({
      value: { kind: "transient", reason: "timeout" },
    });
  });

  it("runs operator hosts under one shared key", async () => {
    holdStuckNames();
    for (let i = 0; i < 10; i++) {
      void lookupFor(OPERATOR_LOOKUPS, `stuck${i}.example.com`).catch(
        () => undefined,
      );
    }
    await nextTurn();
    expect(lookupMock).toHaveBeenCalledTimes(2);
  });
});

describe("createLookupLimiter", () => {
  function deferred() {
    let end: (value?: string) => void = () => {};
    let fail: (err: Error) => void = () => {};
    const promise = new Promise<string>((resolve, reject) => {
      end = (value = "ok") => resolve(value);
      fail = reject;
    });
    return { promise, end, fail };
  }

  it("keeps the slot taken after the caller timed out, until the lookup ends", async () => {
    vi.useFakeTimers();
    const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 1_000 });
    const first = deferred();
    const firstWork = vi.fn(() => first.promise);
    const secondWork = vi.fn(async () => "second");
    const firstResult = run("a", firstWork).catch((e) => e);
    const secondResult = run("a", secondWork).catch((e) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await firstResult).toMatchObject({ code: "ETIMEDOUT" });
    expect(await secondResult).toMatchObject({ code: "ETIMEDOUT" });
    // The second caller left the queue: it is never looked up.
    first.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(secondWork).not.toHaveBeenCalled();

    // The slot is free again once the first lookup ended.
    await expect(run("a", async () => "third")).resolves.toBe("third");
  });

  it("holds the slot while a timed-out lookup is still running", async () => {
    vi.useFakeTimers();
    const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 1_000 });
    const first = deferred();
    void run("a", () => first.promise).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    const next = vi.fn(async () => "next");
    void run("b", next).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(next).not.toHaveBeenCalled();
    first.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("frees the slot when a lookup fails, and the next caller runs", async () => {
    const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 5_000 });
    const first = deferred();
    const failed = run("a", () => first.promise).catch((e: Error) => e);
    const next = run("a", async () => "next");
    first.fail(new Error("ENOTFOUND"));
    expect(await failed).toMatchObject({ message: "ENOTFOUND" });
    await expect(next).resolves.toBe("next");
  });

  it("clears its timer when the lookup ends", async () => {
    vi.useFakeTimers();
    const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 5_000 });
    await run("a", async () => "ok");
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("caller abort", () => {
    it("never starts a queued caller that aborted while it waited", async () => {
      const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 5_000 });
      const first = deferred();
      void run("a", () => first.promise).catch(() => undefined);
      const abort = new AbortController();
      const secondWork = vi.fn(async () => "second");
      const second = run("a", secondWork, abort.signal).catch((e) => e);
      abort.abort(new Error("gone"));
      expect(await second).toMatchObject({ message: "gone" });
      first.end();
      await nextTurn();
      expect(secondWork).not.toHaveBeenCalled();
      await expect(run("a", async () => "third")).resolves.toBe("third");
    });

    it("never queues a caller whose signal is already aborted", async () => {
      const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 5_000 });
      const work = vi.fn(async () => "x");
      const abort = new AbortController();
      abort.abort(new Error("gone"));
      await expect(run("a", work, abort.signal)).rejects.toThrow("gone");
      await nextTurn();
      expect(work).not.toHaveBeenCalled();
    });

    it("keeps the slot of a running lookup until it ends", async () => {
      const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 5_000 });
      const first = deferred();
      const abort = new AbortController();
      const firstResult = run("a", () => first.promise, abort.signal).catch(
        (e) => e,
      );
      await nextTurn();
      abort.abort(new Error("gone"));
      expect(await firstResult).toMatchObject({ message: "gone" });
      const next = vi.fn(async () => "next");
      void run("a", next).catch(() => undefined);
      await nextTurn();
      expect(next).not.toHaveBeenCalled();
      first.end();
      await nextTurn();
      expect(next).toHaveBeenCalledTimes(1);
    });

    it("clears the wait timer and the listener after an abort", async () => {
      vi.useFakeTimers();
      const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 5_000 });
      const abort = new AbortController();
      const remove = vi.spyOn(abort.signal, "removeEventListener");
      await run("a", async () => "ok");
      void run("a", () => deferred().promise).catch(() => undefined);
      void run("a", async () => "x", abort.signal).catch(() => undefined);
      abort.abort();
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      // Only the running lookup's timer is left.
      expect(vi.getTimerCount()).toBe(1);
    });

    it("removes its listener when the lookup ends", async () => {
      const run = createLookupLimiter({ total: 1, perKey: 1, waitMs: 5_000 });
      const abort = new AbortController();
      const remove = vi.spyOn(abort.signal, "removeEventListener");
      await run("a", async () => "ok", abort.signal);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    });

    it("never looks a name up for a mailbox whose deadline passed in the queue", async () => {
      holdStuckNames();
      for (let i = 0; i < 6; i++) {
        void lookupFor(`org-${i}`, `stuck${i}.example.com`).catch(
          () => undefined,
        );
      }
      await nextTurn();
      const outcome = await withMailboxClient(
        {
          orgId: "org-late",
          host: "stuck-late.example.com",
          port: 993,
          security: "tls",
          username: "u",
          password: "pw",
        },
        { connectTimeoutMs: 1_000, socketTimeoutMs: 1_000, totalTimeoutMs: 50 },
        async () => 1,
      );
      expect(outcome).toEqual({ kind: "error", code: "timeout" });
      endStuck();
      await nextTurn();
      expect(lookupMock).not.toHaveBeenCalledWith(
        "stuck-late.example.com",
        expect.anything(),
      );
    });

    it("never looks a name up for a safeFetch that aborted in the queue", async () => {
      holdStuckNames();
      for (let i = 0; i < 6; i++) {
        void lookupFor(`org-${i}`, `stuck${i}.example.com`).catch(
          () => undefined,
        );
      }
      await nextTurn();
      const abort = new AbortController();
      const fetched = safeFetch("https://stuck-late.example.com/x", {
        lookupKey: "org-late",
        signal: abort.signal,
      }).catch((e) => e);
      await nextTurn();
      abort.abort();
      expect(await fetched).toBeInstanceOf(Error);
      endStuck();
      await nextTurn();
      expect(lookupMock).not.toHaveBeenCalledWith(
        "stuck-late.example.com",
        expect.anything(),
      );
    });
  });
});
