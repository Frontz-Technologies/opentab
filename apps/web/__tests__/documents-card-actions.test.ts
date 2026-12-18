import { describe, it, expect } from "vitest";
import {
  cardButtons,
  allowsAction,
  ACTION_OF,
  cardFactsOf,
  type CardButton,
  type CardFacts,
} from "@/lib/documents/card-actions";
import { FLAG_ACTIONS } from "@/lib/documents/flags";

const facts = (over: Partial<CardFacts> = {}): CardFacts => ({
  flagKind: "amount_mismatch",
  reason: "values_differ",
  direction: "purchase",
  ownExpense: true,
  canUseSource: true,
  ...over,
});

describe("cardButtons", () => {
  it("amount_mismatch with an expense: use myDATA values (when possible), keep mine", () => {
    expect(cardButtons(facts())).toEqual(["use_source", "keep_mine"]);
    expect(cardButtons(facts({ canUseSource: false }))).toEqual(["keep_mine"]);
  });

  it("amount_mismatch without an expense: mark as done", () => {
    expect(cardButtons(facts({ ownExpense: false }))).toEqual(["mark_done"]);
  });

  it("possible_duplicate with an expense", () => {
    expect(
      cardButtons(facts({ flagKind: "possible_duplicate", reason: "no_date" })),
    ).toEqual(["not_duplicate", "is_duplicate"]);
  });

  it("several never links", () => {
    for (const ownExpense of [true, false]) {
      const buttons = cardButtons(
        facts({
          flagKind: "possible_duplicate",
          reason: "several",
          ownExpense,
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
          ownExpense: false,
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
      for (const ownExpense of [true, false]) {
        expect(
          cardButtons(facts({ flagKind, direction: "sale", ownExpense })),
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
      is_duplicate: "duplicate",
      mark_done: "dismiss",
      same_document: "same_document",
      different: "different",
    });
  });
});

describe("one action per button", () => {
  it("TX-5e-6: a duplicate card with only the row's match offers Mark as done", () => {
    expect(
      cardButtons(
        facts({
          flagKind: "possible_duplicate",
          reason: "values_differ",
          ownExpense: false,
        }),
      ),
    ).toEqual(["mark_done"]);
  });

  it("TX-5e-7: a duplicate card with the flag's own expense offers both", () => {
    expect(
      cardButtons(
        facts({
          flagKind: "possible_duplicate",
          reason: "values_differ",
          ownExpense: true,
        }),
      ),
    ).toEqual(["not_duplicate", "is_duplicate"]);
  });

  it("TX-5e-9: the page and the guard agree for every card", () => {
    const actions = [...new Set(Object.values(ACTION_OF))];
    for (const kind of [
      "possible_duplicate",
      "amount_mismatch",
      "number_conflict",
      "suggested_match",
    ]) {
      for (const reason of ["several", "values_differ", "no_date"]) {
        for (const direction of ["purchase", "sale"] as const) {
          for (const expenseId of [null, "e1"]) {
            for (const target of [null, "e1", "e2"]) {
              const card = cardFactsOf(
                { kind, reason, expenseId },
                {
                  direction,
                  target: { expenseId: target },
                  canUseSource: true,
                },
              );
              const shown = cardButtons(card).map((b) => ACTION_OF[b]);
              expect(actions.filter((a) => allowsAction(card, a))).toEqual(
                actions.filter((a) => shown.includes(a)),
              );
            }
          }
        }
      }
    }
  });

  it("cardFactsOf: the row's match is not the flag's own expense", () => {
    const own = (expenseId: string | null, target: string | null) =>
      cardFactsOf(
        { kind: "possible_duplicate", reason: "no_date", expenseId },
        {
          direction: "purchase",
          target: { expenseId: target },
          canUseSource: false,
        },
      ).ownExpense;
    expect(own("e1", "e1")).toBe(true);
    expect(own(null, "e1")).toBe(false);
    expect(own("e1", null)).toBe(false);
    expect(own("e1", "e2")).toBe(false);
  });

  it("TX-5e-12: duplicate is not allowed on a several card", () => {
    const card = facts({ flagKind: "possible_duplicate", reason: "several" });
    expect(allowsAction(card, "duplicate")).toBe(false);
  });

  it("TX-5e-14: every button has its own id, and every id is a flag action", () => {
    const ids = Object.values(ACTION_OF);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(FLAG_ACTIONS).toContain(id);
    const buttonsOf = (id: string) =>
      (Object.keys(ACTION_OF) as CardButton[]).filter(
        (b) => ACTION_OF[b] === id,
      );
    expect(buttonsOf("duplicate")).toEqual(["is_duplicate"]);
    expect(buttonsOf("dismiss")).toEqual(["mark_done"]);
  });

  it("a forged dismiss does not pass on a card that offers It is a duplicate", () => {
    const card = facts({
      flagKind: "possible_duplicate",
      reason: "no_date",
      ownExpense: true,
    });
    expect(allowsAction(card, "duplicate")).toBe(true);
    expect(allowsAction(card, "dismiss")).toBe(false);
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
