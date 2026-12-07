import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "../lib/random-uuid";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("randomUUID", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses crypto.randomUUID when the browser exposes it", () => {
    const spy = vi.spyOn(globalThis.crypto, "randomUUID");
    expect(randomUUID()).toMatch(UUID_V4);
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });

  it("falls back to getRandomValues in an insecure context", () => {
    // Plain-HTTP LAN origins have getRandomValues but no randomUUID.
    const insecureCrypto = {
      getRandomValues: globalThis.crypto.getRandomValues.bind(
        globalThis.crypto,
      ),
    };
    vi.stubGlobal("crypto", insecureCrypto);
    expect("randomUUID" in globalThis.crypto).toBe(false);

    const ids = Array.from({ length: 200 }, () => randomUUID());
    for (const id of ids) expect(id).toMatch(UUID_V4);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("sets the version and variant bits even on all-ones random bytes", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (arr: Uint8Array) => arr.fill(0xff),
    });
    expect(randomUUID()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });
});
