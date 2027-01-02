import { describe, it, expect } from "vitest";
import { chooseForNotDuplicate } from "@/lib/inbox/not-duplicate-choice";
import type { Decision } from "@/lib/inbox/reconcile-types";

describe("chooseForNotDuplicate", () => {
  it("C-1: new decision stays new", () => {
    const decision: Decision = { kind: "new" };
    expect(chooseForNotDuplicate(decision, "E1")).toEqual({ kind: "new" });
  });

  it("C-2: link via uid to a non-rejected expense is kept", () => {
    const decision: Decision = {
      kind: "link",
      target: { type: "purchase", id: "E2" },
      via: "uid",
    };
    expect(chooseForNotDuplicate(decision, "E1")).toEqual({
      kind: "link",
      target: { type: "purchase", id: "E2" },
      via: "uid",
    });
  });

  it("C-3: link via mark to a non-rejected expense is kept", () => {
    const decision: Decision = {
      kind: "link",
      target: { type: "purchase", id: "E2" },
      via: "mark",
    };
    expect(chooseForNotDuplicate(decision, "E1")).toEqual({
      kind: "link",
      target: { type: "purchase", id: "E2" },
      via: "mark",
    });
  });

  it("C-4: link via uid to the rejected expense becomes new", () => {
    const decision: Decision = {
      kind: "link",
      target: { type: "purchase", id: "E1" },
      via: "uid",
    };
    expect(chooseForNotDuplicate(decision, "E1")).toEqual({ kind: "new" });
  });

  it("C-5: link via number_amount becomes new", () => {
    const decision: Decision = {
      kind: "link",
      target: { type: "purchase", id: "E2" },
      via: "number_amount",
    };
    expect(chooseForNotDuplicate(decision, "E1")).toEqual({ kind: "new" });
  });

  it("C-6: link to a waiting record becomes new", () => {
    const decision: Decision = {
      kind: "link",
      target: { type: "source", id: "S1" },
      via: "uid",
    };
    expect(chooseForNotDuplicate(decision, "E1")).toEqual({ kind: "new" });
  });

  it("C-7: review several becomes new", () => {
    const decision: Decision = {
      kind: "review",
      reason: "several",
      candidates: [
        { type: "purchase", id: "E2" },
        { type: "purchase", id: "E3" },
      ],
      differences: [],
    };
    expect(chooseForNotDuplicate(decision, "E1")).toEqual({ kind: "new" });
  });

  it("C-8: review source_differs becomes new", () => {
    const decision: Decision = {
      kind: "review",
      reason: "source_differs",
      candidates: [{ type: "purchase", id: "E2" }],
      differences: [],
    };
    expect(chooseForNotDuplicate(decision, "E1")).toEqual({ kind: "new" });
  });

  it("C-9: with no rejected expense a uid link is kept", () => {
    const decision: Decision = {
      kind: "link",
      target: { type: "purchase", id: "E1" },
      via: "uid",
    };
    expect(chooseForNotDuplicate(decision, null)).toEqual({
      kind: "link",
      target: { type: "purchase", id: "E1" },
      via: "uid",
    });
  });
});
