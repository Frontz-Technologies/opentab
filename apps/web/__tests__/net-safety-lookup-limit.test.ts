import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));

vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

import { assertPublicAddresses } from "@/lib/net-safety";

const LIMITER_KEY = Symbol.for("opentab.net-safety.lookup-limiter");
const PUBLIC = [{ address: "93.184.216.34", family: 4 }];

/** Lookups that never answer on their own; the test settles them at the end. */
const stuck: Array<() => void> = [];

function holdLookups() {
  lookupMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        stuck.push(() => resolve(PUBLIC));
      }),
  );
}

function settleStuck() {
  for (const release of stuck.splice(0)) release();
}

const savedThreads = process.env.UV_THREADPOOL_SIZE;

beforeEach(() => {
  lookupMock.mockReset();
  // The limiter reads the thread count when it is first used.
  delete (globalThis as Record<symbol, unknown>)[LIMITER_KEY];
  process.env.UV_THREADPOOL_SIZE = "16";
});

afterEach(() => {
  settleStuck();
  vi.useRealTimers();
  delete (globalThis as Record<symbol, unknown>)[LIMITER_KEY];
  if (savedThreads === undefined) delete process.env.UV_THREADPOOL_SIZE;
  else process.env.UV_THREADPOOL_SIZE = savedThreads;
});

function lookupFor(key: string, host: string) {
  return assertPublicAddresses(host, { lookupKey: key } as never);
}

describe("lookup limit per key", () => {
  it("starts at most 2 lookups for one key at once", async () => {
    holdLookups();
    const calls = Array.from({ length: 10 }, (_, i) =>
      lookupFor("org-a", `h${i}.example.com`).catch(() => undefined),
    );
    await vi.waitFor(() => expect(lookupMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(lookupMock.mock.calls.length).toBeLessThanOrEqual(2);
    settleStuck();
    void calls;
  });

  it("lets another key start at once while the first is stuck", async () => {
    holdLookups();
    for (let i = 0; i < 10; i++) {
      void lookupFor("org-a", `h${i}.example.com`).catch(() => undefined);
    }
    lookupMock.mockImplementationOnce(() => Promise.resolve(PUBLIC));
    await expect(lookupFor("org-b", "b.example.com")).resolves.toEqual([
      { address: "93.184.216.34", family: 4 },
    ]);
  });
});

describe("wait limit", () => {
  it("rejects a stuck lookup with ETIMEDOUT at 8 s, not before", async () => {
    vi.useFakeTimers();
    holdLookups();
    let outcome: unknown = "pending";
    void lookupFor("org-a", "slow.example.com").catch((e) => {
      outcome = e;
    });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toMatchObject({ code: "ETIMEDOUT" });
  });
});
