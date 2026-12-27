import { describe, expect, it } from "vitest";
import {
  changesNothing,
  diffKey,
  diffOf,
  sameDiff,
  visibleDiff,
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

describe("always shown and hidden facts", () => {
  const before = { total: "124.00", _v: "t1", note: "a", gone: null };
  const after = { total: "124.00", _v: "t1", note: "a", gone: null };

  it("keeps a named field and a hidden field that did not change, but not a null one", () => {
    expect(diffOf(before, after, ["total", "gone"])).toEqual({
      total: { before: "124.00", after: "124.00" },
      _v: { before: "t1", after: "t1" },
    });
  });

  it("a name ending in * names a group", () => {
    const d = diffOf(
      { "documents.0": "x", other: "y" },
      { "documents.0": "x", other: "y" },
      ["documents.*"],
    );
    expect(Object.keys(d)).toEqual(["documents.0"]);
  });

  it("a kept field is compared by the run: 124.00 against 12,400.00 differs", () => {
    const approved = diffOf({ total: "124.00" }, { total: "124.00" }, [
      "total",
    ]);
    const now = diffOf({ total: "12400.00" }, { total: "12400.00" }, ["total"]);
    expect(sameDiff(approved, now)).toBe(false);
    expect(sameDiff(approved, approved)).toBe(true);
  });

  it("a hidden field is compared by the run", () => {
    expect(
      sameDiff(
        diffOf({ _v: "t1" }, { _v: "t1" }),
        diffOf({ _v: "t2" }, { _v: "t2" }),
      ),
    ).toBe(false);
  });

  it("visibleDiff drops hidden fields only", () => {
    expect(visibleDiff(diffOf({ a: 1, _h: 1 }, { a: 2, _h: 2 }))).toEqual({
      a: { before: 1, after: 2 },
    });
  });

  it("nothing changes when only kept or hidden fields are there", () => {
    expect(changesNothing(diffOf(before, after, ["total"]))).toBe(true);
    expect(changesNothing(diffOf({ _v: 1, a: 1 }, { _v: 2, a: 1 }))).toBe(true);
    expect(changesNothing(diffOf({ a: 1 }, { a: 2 }))).toBe(false);
  });
});
