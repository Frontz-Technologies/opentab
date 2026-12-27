import { describe, it, expect } from "vitest";
import {
  UNIT_CODES,
  unitCodeFor,
  isServiceUnit,
  unitWord,
  type UnitCode,
} from "@/lib/books/units";

describe("unitCodeFor", () => {
  it.each([
    ["item", "C62"],
    ["unit", "C62"],
    ["hour", "HUR"],
    ["day", "DAY"],
    ["service", "E48"],
    ["kg", "KGM"],
  ])("maps %s to %s", (word, expected) => {
    expect(unitCodeFor(word)).toBe(expected);
  });

  it("returns null for null and empty string", () => {
    expect(unitCodeFor(null)).toBeNull();
    expect(unitCodeFor("")).toBeNull();
  });

  it("throws for an unknown word", () => {
    expect(() => unitCodeFor("box")).toThrow("unknown unit");
    expect(() => unitCodeFor("constructor")).toThrow("unknown unit");
  });
});

describe("isServiceUnit", () => {
  it.each<[UnitCode | null, boolean]>([
    ["E48", true],
    ["HUR", true],
    ["DAY", true],
    ["C62", false],
    ["KGM", false],
    [null, false],
  ])("isServiceUnit(%s) is %s", (code, expected) => {
    expect(isServiceUnit(code)).toBe(expected);
  });
});

describe("UNIT_CODES", () => {
  it("lists the supported codes", () => {
    expect(UNIT_CODES).toEqual([
      "C62",
      "HUR",
      "DAY",
      "E48",
      "MON",
      "KGM",
      "LTR",
      "MTR",
      "KMT",
      "MTK",
    ]);
  });
});

describe("unitWord", () => {
  it.each([
    ["HUR", "hour"],
    ["C62", "unit"],
    ["MTK", "m²"],
    ["XYZ", "XYZ"],
    [null, null],
  ])("%s prints as %s", (code, word) => {
    expect(unitWord(code)).toBe(word);
  });

  it("has a word for every unit code", () => {
    for (const code of UNIT_CODES) expect(unitWord(code)).not.toBe(code);
  });
});
