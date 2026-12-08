import { describe, it, expect } from "vitest";
import { HostPacer } from "@/lib/document-fetch/host-pacing";

function setup() {
  let t = 1_000_000;
  const slept: number[] = [];
  const pacer = new HostPacer(
    2000,
    async (ms) => {
      slept.push(ms);
      t += ms;
    },
    () => t,
  );
  return { pacer, slept, advance: (ms: number) => (t += ms) };
}

describe("HostPacer", () => {
  it("waits so two requests to one host start 2 seconds apart", async () => {
    const { pacer, slept, advance } = setup();
    await pacer.wait("a.example");
    advance(500);
    await pacer.wait("a.example");
    expect(slept).toEqual([1500]);
    advance(5000);
    await pacer.wait("a.example");
    expect(slept).toEqual([1500]);
  });

  it("does not delay a different host", async () => {
    const { pacer, slept } = setup();
    await pacer.wait("a.example");
    await pacer.wait("b.example");
    expect(slept).toEqual([]);
  });

  it("trips after three transient failures in a row, and a good answer resets", () => {
    const { pacer } = setup();
    pacer.record("a.example", true);
    pacer.record("a.example", true);
    pacer.record("a.example", false);
    pacer.record("a.example", true);
    pacer.record("a.example", true);
    expect(pacer.tripped("a.example")).toBe(false);
    pacer.record("a.example", true);
    expect(pacer.tripped("a.example")).toBe(true);
    expect(pacer.tripped("b.example")).toBe(false);
  });
});
