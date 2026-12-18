import { describe, it, expect } from "vitest";
import { DOCUMENT_FLAG_KIND } from "@opentab/db/schema";
import { reviewFlagOf } from "@/lib/documents/settle-purchase";
import type {
  Decision,
  Difference,
  ReviewReason,
  Target,
} from "@/lib/documents/reconcile-types";

const rev = (
  reason: ReviewReason,
  candidates: Target[],
  differences: Difference[] = [],
): Extract<Decision, { kind: "review" }> => ({
  kind: "review",
  reason,
  candidates,
  differences,
});

const expense = (id: string): Target => ({ type: "expense", id });
const source = (id: string): Target => ({ type: "source", id });
const invoice = { kind: "invoice" };

describe("reviewFlagOf", () => {
  it("R-1 values_differ on an invoice is an amount_mismatch with the differences", () => {
    const differences: Difference[] = [
      { field: "amount", ours: "10.00", theirs: "12.00" },
    ];
    expect(
      reviewFlagOf(rev("values_differ", [expense("e1")], differences), invoice),
    ).toEqual({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      target: { type: "expense", id: "e1" },
      differences,
      reason: "values_differ",
      candidates: [],
    });
  });

  it("R-2 source_differs is an amount_mismatch", () => {
    expect(
      reviewFlagOf(rev("source_differs", [expense("e1")]), invoice)?.kind,
    ).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
  });

  it("R-3 several is a possible_duplicate on the first expense", () => {
    const flag = reviewFlagOf(
      rev("several", [expense("e1"), expense("e2")]),
      invoice,
    );
    expect(flag?.kind).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);
    expect(flag?.target).toEqual({ type: "expense", id: "e1" });
    expect(flag?.reason).toBe("several");
  });

  it("R-4 number_missing is a possible_duplicate", () => {
    expect(
      reviewFlagOf(rev("number_missing", [expense("e1")]), invoice)?.kind,
    ).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);
  });

  it("R-5 values_differ on a credit note is never a mismatch card", () => {
    expect(
      reviewFlagOf(rev("values_differ", [expense("e1")]), {
        kind: "credit_note",
      })?.kind,
    ).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);
  });

  it("R-6 several naming only a waiting record has no flag", () => {
    expect(reviewFlagOf(rev("several", [source("s1")]), invoice)).toBeNull();
  });

  it("R-7 several with a source then an expense targets the expense", () => {
    const flag = reviewFlagOf(
      rev("several", [source("s1"), expense("e2")]),
      invoice,
    );
    expect(flag?.kind).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);
    expect(flag?.target).toEqual({ type: "expense", id: "e2" });
  });

  it.each(["no_date", "series", "no_tax_id"] as const)(
    "R-8 %s is a possible_duplicate",
    (reason) => {
      expect(reviewFlagOf(rev(reason, [expense("e1")]), invoice)?.kind).toBe(
        DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      );
    },
  );

  it("R-9 needs_person is a possible_duplicate", () => {
    expect(
      reviewFlagOf(rev("needs_person", [expense("e1")]), invoice)?.kind,
    ).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);
  });
});
