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

  it("does not leak the input", () => {
    expect(hashInput({ password: "hunter2" }, "secret")).not.toContain(
      "hunter2",
    );
  });
});
