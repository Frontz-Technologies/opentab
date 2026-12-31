import { describe, expect, it } from "vitest";
import type { InboxItemDirection } from "@opentab/db/schema";
import { documentKindOf, isCredit } from "@/lib/inbox/document-kind";
import type { SourceRecordKind } from "@/lib/inbox/types";

describe("document kind mapping", () => {
  it.each<[InboxItemDirection, SourceRecordKind, string]>([
    ["purchase", "invoice", "bill"],
    ["sale", "invoice", "invoice"],
    ["purchase", "receipt", "bill"],
    ["sale", "receipt", "invoice"],
    ["purchase", "credit_note", "supplier_credit"],
    ["sale", "credit_note", "credit_note"],
  ])(
    "maps each source kind and direction to a document kind",
    (direction, sourceKind, expected) => {
      expect(documentKindOf(direction, sourceKind)).toBe(expected);
    },
  );

  it("knows which kinds are credits", () => {
    expect(isCredit("credit_note")).toBe(true);
    expect(isCredit("supplier_credit")).toBe(true);
    expect(isCredit("invoice")).toBe(false);
    expect(isCredit("bill")).toBe(false);
  });
});
