import { describe, expect, it } from "vitest";
import { sameDecision } from "@/lib/documents/same-decision";
import type { Decision, Target } from "@/lib/documents/reconcile-types";

const link = (target: Target, via: "uid" | "mark" = "uid"): Decision => ({
  kind: "link",
  target,
  via,
});
const review = (
  reason: "several" | "values_differ",
  candidates: Target[],
): Decision => ({ kind: "review", reason, candidates, differences: [] });
const expense = (id: string): Target => ({ type: "expense", id });
const source = (id: string): Target => ({ type: "source", id });
const pending = (index: number): Target => ({ type: "pending", index });

describe("sameDecision", () => {
  it("new agrees whatever the suggestion", () => {
    expect(
      sameDecision(
        { kind: "new" },
        { kind: "new", suggestion: { expenseId: "e1" } },
      ),
    ).toBe(true);
  });

  it("new and link differ", () => {
    expect(sameDecision({ kind: "new" }, link(expense("e1")))).toBe(false);
  });

  it("a link ignores how it was found", () => {
    expect(
      sameDecision(link(expense("e1"), "uid"), link(expense("e1"), "mark")),
    ).toBe(true);
  });

  it("links to other targets or other target types differ", () => {
    expect(sameDecision(link(expense("e1")), link(expense("e2")))).toBe(false);
    expect(sameDecision(link(expense("e1")), link(source("e1")))).toBe(false);
  });

  it("a review ignores candidate order and duplicates", () => {
    expect(
      sameDecision(
        review("values_differ", [expense("e1"), expense("e2")]),
        review("values_differ", [expense("e2"), expense("e1"), expense("e1")]),
      ),
    ).toBe(true);
  });

  it("reviews with another reason or another candidate set differ", () => {
    expect(
      sameDecision(
        review("values_differ", [expense("e1")]),
        review("several", [expense("e1")]),
      ),
    ).toBe(false);
    expect(
      sameDecision(
        review("values_differ", [expense("e1")]),
        review("values_differ", [expense("e1"), expense("e2")]),
      ),
    ).toBe(false);
  });

  it("throws for a pending target in the expected decision", () => {
    expect(() => sameDecision(link(pending(0)), { kind: "new" })).toThrow(
      /pending/,
    );
    expect(() =>
      sameDecision(review("several", [expense("e1"), pending(1)]), {
        kind: "new",
      }),
    ).toThrow(/pending/);
  });

  it("does not throw for a pending target in the current decision", () => {
    expect(sameDecision(link(expense("e1")), link(pending(0)))).toBe(false);
  });
});
