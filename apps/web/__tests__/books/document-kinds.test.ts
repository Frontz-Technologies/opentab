import { describe, it, expect } from "vitest";
import {
  KINDS,
  DIRECTION,
  SIGN,
  TYPE_CODE,
  CREDIT_KINDS,
  LINK_PAIRS,
  canLink,
  type Kind,
} from "@/lib/books/kinds";

describe("KINDS", () => {
  it("lists the seven document kinds", () => {
    expect(KINDS).toEqual([
      "invoice",
      "credit_note",
      "debit_note",
      "proforma",
      "quote",
      "bill",
      "supplier_credit",
    ]);
  });
});

describe("DIRECTION", () => {
  it.each<[Kind, string]>([
    ["invoice", "sale"],
    ["credit_note", "sale"],
    ["debit_note", "sale"],
    ["proforma", "sale"],
    ["quote", "sale"],
    ["bill", "purchase"],
    ["supplier_credit", "purchase"],
  ])("maps %s to %s", (kind, direction) => {
    expect(DIRECTION[kind]).toBe(direction);
  });
});

describe("SIGN", () => {
  it.each<[Kind, number]>([
    ["invoice", 1],
    ["debit_note", 1],
    ["credit_note", -1],
    ["bill", 1],
    ["supplier_credit", -1],
    ["quote", 0],
    ["proforma", 0],
  ])("maps %s to %s", (kind, sign) => {
    expect(SIGN[kind]).toBe(sign);
  });
});

describe("TYPE_CODE", () => {
  it.each<[Kind, string | null]>([
    ["invoice", "380"],
    ["credit_note", "381"],
    ["debit_note", "383"],
    ["proforma", "325"],
    ["quote", null],
    ["bill", "380"],
    ["supplier_credit", "381"],
  ])("maps %s to %s", (kind, code) => {
    expect(TYPE_CODE[kind]).toBe(code);
  });
});

describe("CREDIT_KINDS", () => {
  it("lists credit kinds", () => {
    expect(CREDIT_KINDS).toEqual(["credit_note", "supplier_credit"]);
  });
});

describe("LINK_PAIRS", () => {
  it("defines credits pairs", () => {
    expect(LINK_PAIRS.credits).toEqual([
      ["credit_note", "invoice"],
      ["credit_note", "debit_note"],
      ["supplier_credit", "bill"],
    ]);
  });

  it("defines debits pairs", () => {
    expect(LINK_PAIRS.debits).toEqual([["debit_note", "invoice"]]);
  });

  it("defines converted_from pairs", () => {
    expect(LINK_PAIRS.converted_from).toEqual([
      ["invoice", "quote"],
      ["proforma", "quote"],
      ["invoice", "proforma"],
    ]);
  });
});

describe("canLink", () => {
  it("links credit_note to invoice as credits", () => {
    expect(canLink("credits", "credit_note", "invoice")).toBe(true);
  });

  it("does not link credit_note to bill as credits", () => {
    expect(canLink("credits", "credit_note", "bill")).toBe(false);
  });

  it("links invoice to quote as converted_from", () => {
    expect(canLink("converted_from", "invoice", "quote")).toBe(true);
  });

  it("does not link invoice to debit_note as debits", () => {
    expect(canLink("debits", "invoice", "debit_note")).toBe(false);
  });
});

describe("coverage", () => {
  it.each(KINDS)(
    "kind %s has DIRECTION, SIGN and TYPE_CODE entries",
    (kind) => {
      expect(Object.hasOwn(DIRECTION, kind)).toBe(true);
      expect(Object.hasOwn(SIGN, kind)).toBe(true);
      expect(Object.hasOwn(TYPE_CODE, kind)).toBe(true);
    },
  );
});
