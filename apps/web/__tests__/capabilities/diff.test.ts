import { describe, expect, it } from "vitest";
import {
  diffKey,
  diffOf,
  sameDiff,
  type Diff,
  type Facts,
} from "@/lib/capabilities/core/diff";

describe("diffOf", () => {
  it.each<{ name: string; before: Facts; after: Facts; expected: Diff }>([
    { name: "no change", before: { a: 1 }, after: { a: 1 }, expected: {} },
    {
      name: "changed field",
      before: { a: 1, b: "x" },
      after: { a: 2, b: "x" },
      expected: { a: { before: 1, after: 2 } },
    },
    {
      name: "create",
      before: {},
      after: { a: 1, c: true },
      expected: {
        a: { before: null, after: 1 },
        c: { before: null, after: true },
      },
    },
    {
      name: "delete",
      before: { a: 1 },
      after: {},
      expected: { a: { before: 1, after: null } },
    },
    {
      name: "missing equals null",
      before: { a: null },
      after: {},
      expected: {},
    },
  ])("$name", ({ before, after, expected }) => {
    expect(diffOf(before, after)).toEqual(expected);
  });

  it("sorts the keys", () => {
    const d = diffOf({ c: 1, a: 1 }, { c: 2, a: 2 });
    expect(Object.keys(d)).toEqual(["a", "c"]);
  });
});

describe("sameDiff", () => {
  it.each([
    [
      "another key order",
      { a: { before: 1, after: 2 }, b: { before: null, after: 3 } },
      { b: { before: null, after: 3 }, a: { before: 1, after: 2 } },
      true,
    ],
    [
      "another value",
      { a: { before: 1, after: 2 } },
      { a: { before: 1, after: 3 } },
      false,
    ],
    ["null", null, {}, false],
    ["arrays", [], [], false],
  ])("%s", (_n, a, b, expected) => {
    expect(sameDiff(a, b)).toBe(expected);
  });

  it("diffKey ignores key order", () => {
    expect(
      diffKey({ b: { before: 1, after: 2 }, a: { before: 0, after: 1 } }),
    ).toBe('[["a",0,1],["b",1,2]]');
  });
});
