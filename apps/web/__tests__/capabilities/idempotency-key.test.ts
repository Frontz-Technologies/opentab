import { describe, expect, it } from "vitest";
import { isValidKey } from "@/lib/capabilities/core/idempotency";

describe("isValidKey", () => {
  it.each([
    ["a", true],
    ["agent:t1:call_9", true],
    ["a".repeat(255), true],
    ["a".repeat(256), false],
    ["", false],
    ["a b", false],
    ["a\n", false],
    ["é", false],
  ])("%j gives %s", (key, expected) => {
    expect(isValidKey(key)).toBe(expected);
  });
});
