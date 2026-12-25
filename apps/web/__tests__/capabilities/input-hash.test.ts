import { describe, expect, it } from "vitest";
import { z } from "zod";
import { hashInput } from "@/lib/capabilities/core/input-hash";

describe("hashInput", () => {
  it("returns 64 hex chars", () => {
    expect(hashInput({ a: 1 }, "secret")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is stable for the same input", () => {
    expect(hashInput({ a: 1, b: [2, 3] }, "secret")).toBe(
      hashInput({ a: 1, b: [2, 3] }, "secret"),
    );
  });

  it("differs for another input or another secret", () => {
    expect(hashInput({ a: 1 }, "secret")).not.toBe(
      hashInput({ a: 2 }, "secret"),
    );
    expect(hashInput({ a: 1 }, "secret-a")).not.toBe(
      hashInput({ a: 1 }, "secret-b"),
    );
  });

  it("throws without a secret", () => {
    expect(() => hashInput({ a: 1 }, "")).toThrow(
      "BETTER_AUTH_SECRET is required",
    );
  });

  it("is equal for zod-parsed input with swapped key order", () => {
    const s = z.object({ a: z.string(), b: z.number() });
    expect(hashInput(s.parse({ a: "x", b: 1 }), "k")).toBe(
      hashInput(s.parse({ b: 1, a: "x" }), "k"),
    );
  });

  it("hashes a date as its ISO text", () => {
    expect(hashInput({ at: new Date("2026-01-01T00:00:00Z") }, "k")).toBe(
      hashInput({ at: "2026-01-01T00:00:00.000Z" }, "k"),
    );
  });

  it.each([[NaN], [Infinity], [Symbol("x")]])("refuses %s", (value) => {
    expect(() => hashInput({ v: value }, "k")).toThrow("cannot be written");
  });

  it("does not leak the input", () => {
    expect(hashInput({ password: "hunter2" }, "secret")).not.toContain(
      "hunter2",
    );
  });

  it("is equal for records and loose objects with swapped key order", () => {
    const record = z.record(z.string(), z.number());
    expect(hashInput(record.parse({ a: 1, b: 2 }), "k")).toBe(
      hashInput(record.parse({ b: 2, a: 1 }), "k"),
    );
    const loose = z.looseObject({ a: z.string() });
    expect(
      hashInput(loose.parse({ a: "x", z: { q: 1, p: 2 }, y: 1 }), "k"),
    ).toBe(hashInput(loose.parse({ y: 1, z: { p: 2, q: 1 }, a: "x" }), "k"));
  });

  it("keeps the order of an array", () => {
    expect(hashInput([1, 2], "k")).not.toBe(hashInput([2, 1], "k"));
  });

  it.each([
    ["a Map", { m: new Map([["a", 1]]) }],
    ["a Set", { s: new Set([1]) }],
    ["a function", { f: () => 1 }],
    ["a bigint", { n: BigInt(1) }],
  ])("refuses %s, which JSON cannot hold", (_n, value) => {
    expect(() => hashInput(value, "k")).toThrow("JSON");
  });
});
