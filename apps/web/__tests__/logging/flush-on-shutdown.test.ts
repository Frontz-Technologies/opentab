import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

import { flushRemote } from "@/lib/logging/flush";
import {
  deferExitUntilFlushed,
  flushOnShutdown,
} from "@/lib/logging/flush-on-shutdown";

vi.mock("@/lib/logging/flush", () => ({ flushRemote: vi.fn() }));

const flushRemoteMock = vi.mocked(flushRemote);

let originalExit: typeof process.exit;
let exitSpy: ReturnType<typeof vi.fn>;
let listenersBefore: Function[];

beforeEach(() => {
  originalExit = process.exit;
  exitSpy = vi.fn();
  process.exit = exitSpy as unknown as typeof process.exit;
  delete process.env.NEXT_MANUAL_SIG_HANDLE;
  flushRemoteMock.mockReset();
  listenersBefore = process.listeners("SIGTERM");
});

afterEach(() => {
  process.exit = originalExit;
  for (const listener of process.listeners("SIGTERM")) {
    if (!listenersBefore.includes(listener))
      process.removeListener("SIGTERM", listener as never);
  }
  delete process.env.NEXT_MANUAL_SIG_HANDLE;
});

function deferredFlush() {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  flushRemoteMock.mockImplementation(() => promise);
  return { resolve };
}

describe("deferExitUntilFlushed", () => {
  it("holds process.exit until the flush settles, then exits and restores process.exit", async () => {
    const flush = deferredFlush();
    deferExitUntilFlushed();
    process.exit(0);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(flushRemoteMock).toHaveBeenCalledTimes(1);

    // eslint-disable-next-line no-restricted-syntax -- proves nothing happened: process.exit must not run before the flush settles, so there is no event to await
    await new Promise((r) => setTimeout(r, 20));
    expect(exitSpy).not.toHaveBeenCalled();

    flush.resolve(true);
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
    expect(process.exit).toBe(exitSpy);
  });

  it.each([0, 1])(
    "exits with code %i even when the flush reports failure",
    async (code) => {
      const flush = deferredFlush();
      deferExitUntilFlushed();
      process.exit(code);
      expect(exitSpy).not.toHaveBeenCalled();

      flush.resolve(false);
      await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(code));
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(process.exit).toBe(exitSpy);
    },
  );

  it("passes a second exit straight through while the flush is pending", async () => {
    const flush = deferredFlush();
    deferExitUntilFlushed();
    process.exit(0);
    process.exit(1);

    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(flushRemoteMock).toHaveBeenCalledTimes(1);

    flush.resolve(false);
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledTimes(2));
  });
});

describe("flushOnShutdown", () => {
  it("adds exactly one SIGTERM listener bound to deferExitUntilFlushed", () => {
    flushOnShutdown();
    const listeners = process.listeners("SIGTERM");
    expect(listeners.length).toBe(listenersBefore.length + 1);
    expect(listeners).toContain(deferExitUntilFlushed);
  });

  it("adds no listener when NEXT_MANUAL_SIG_HANDLE is set", () => {
    process.env.NEXT_MANUAL_SIG_HANDLE = "1";
    flushOnShutdown();
    expect(process.listeners("SIGTERM").length).toBe(listenersBefore.length);
  });
});

describe("next shutdown pin", () => {
  it("closes the server before process.exit(0) and honours NEXT_MANUAL_SIG_HANDLE", () => {
    const require = createRequire(import.meta.url);
    const source = readFileSync(
      require.resolve("next/dist/server/lib/start-server.js"),
      "utf8",
    );
    const closeIndex = source.search(/server\.close\(/);
    const exitIndex = source.search(/process\.exit\(0\)/);
    const ok =
      closeIndex !== -1 &&
      exitIndex !== -1 &&
      closeIndex < exitIndex &&
      source.includes("if (!process.env.NEXT_MANUAL_SIG_HANDLE)");
    if (!ok) {
      throw new Error(
        "Next shutdown changed: revisit apps/web/lib/logging/flush-on-shutdown.ts",
      );
    }
  });
});
