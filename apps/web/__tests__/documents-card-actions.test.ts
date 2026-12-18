import { describe, it, expect } from "vitest";
import {
  cardButtons,
  allowsAction,
  ACTION_OF,
  type CardFacts,
} from "@/lib/documents/card-actions";

const facts = (over: Partial<CardFacts> = {}): CardFacts => ({
  flagKind: "amount_mismatch",
  reason: "values_differ",
  direction: "purchase",
  hasExpense: true,
  canUseSource: true,
  ...over,
});

describe("cardButtons", () => {
  it("amount_mismatch with an expense: use myDATA values (when possible), keep mine", () => {
    expect(cardButtons(facts())).toEqual(["use_source", "keep_mine"]);
    expect(cardButtons(facts({ canUseSource: false }))).toEqual(["keep_mine"]);
  });

  it("amount_mismatch without an expense: mark as done", () => {
    expect(cardButtons(facts({ hasExpense: false }))).toEqual(["mark_done"]);
  });

  it("possible_duplicate with an expense", () => {
    expect(
      cardButtons(facts({ flagKind: "possible_duplicate", reason: "no_date" })),
    ).toEqual(["not_duplicate", "is_duplicate"]);
  });

  it("several never links", () => {
    for (const hasExpense of [true, false]) {
      const buttons = cardButtons(
        facts({
          flagKind: "possible_duplicate",
          reason: "several",
          hasExpense,
        }),
      );
      expect(buttons).toEqual(["not_duplicate", "mark_done"]);
    }
  });

  it("possible_duplicate without an expense", () => {
    expect(
      cardButtons(
        facts({
          flagKind: "possible_duplicate",
          reason: "no_date",
          hasExpense: false,
        }),
      ),
    ).toEqual(["mark_done"]);
  });

  it("a sale card only has mark as done", () => {
    for (const flagKind of [
      "amount_mismatch",
      "possible_duplicate",
      "number_conflict",
      "source_review",
    ]) {
      for (const hasExpense of [true, false]) {
        expect(
          cardButtons(facts({ flagKind, direction: "sale", hasExpense })),
        ).toEqual(["mark_done"]);
      }
    }
  });

  it("other kinds only have mark as done", () => {
    for (const flagKind of [
      "source_review",
      "cancelled_in_source",
      "other_flag",
      "mystery_kind",
    ]) {
      expect(cardButtons(facts({ flagKind, reason: null }))).toEqual([
        "mark_done",
      ]);
      expect(cardButtons(facts({ flagKind }))).toEqual(["mark_done"]);
    }
  });

  it("no kind, no buttons", () => {
    expect(cardButtons(facts({ flagKind: null }))).toEqual([]);
  });

  it("a review flag without a reason throws", () => {
    for (const flagKind of [
      "possible_duplicate",
      "amount_mismatch",
      "number_conflict",
    ]) {
      for (const direction of ["purchase", "sale"] as const) {
        expect(() =>
          cardButtons(facts({ flagKind, reason: null, direction })),
        ).toThrow();
      }
    }
  });
});

describe("ACTION_OF", () => {
  it("maps buttons to flag actions", () => {
    expect(ACTION_OF).toEqual({
      use_source: "use_source",
      keep_mine: "keep",
      not_duplicate: "not_duplicate",
      is_duplicate: "dismiss",
      mark_done: "dismiss",
      same_document: "same_document",
      different: "different",
    });
  });
});

describe("allowsAction", () => {
  it("allows what a button does", () => {
    expect(allowsAction(facts(), "keep")).toBe(true);
    expect(allowsAction(facts({ canUseSource: false }), "use_source")).toBe(
      true,
    );
    expect(allowsAction(facts({ direction: "sale" }), "keep")).toBe(false);
    expect(allowsAction(facts({ direction: "sale" }), "dismiss")).toBe(true);
    expect(allowsAction(facts({ direction: "sale" }), "not_duplicate")).toBe(
      false,
    );
  });

  it("several allows dismiss and not_duplicate, never keep", () => {
    const card = facts({ flagKind: "possible_duplicate", reason: "several" });
    expect(allowsAction(card, "dismiss")).toBe(true);
    expect(allowsAction(card, "not_duplicate")).toBe(true);
    expect(allowsAction(card, "keep")).toBe(false);
  });
});
