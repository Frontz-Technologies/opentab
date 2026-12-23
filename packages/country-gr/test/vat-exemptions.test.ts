import { describe, it, expect } from "vitest";
import { taxTableFor } from "@opentab/country-kit";
import { vatTable, VAT_EXEMPTION_CATEGORIES } from "../src/tax-tables";
import {
  myDataExemptionCode,
  fromMyDataExemptionCode,
  zeroRatedLineErrors,
} from "../src/mydata";

const { rates, exemptions } = taxTableFor(vatTable, 2026).values;

describe("AC-1 exemption entries", () => {
  it("has a category, provision, deduction right, myDATA code and source each", () => {
    expect(exemptions.length).toBeGreaterThan(0);
    const ids = new Set<string>();
    const pairs = new Set<string>();
    for (const e of exemptions) {
      expect(VAT_EXEMPTION_CATEGORIES).toContain(e.categoryCode);
      expect(e.provision.length).toBeGreaterThan(0);
      expect(typeof e.deductible).toBe("boolean");
      expect(Number.isInteger(e.myDataCode)).toBe(true);
      expect(e.myDataCode).toBeGreaterThanOrEqual(1);
      expect(e.myDataCode).toBeLessThanOrEqual(31);
      expect(e.source.url.startsWith("https://www.aade.gr/")).toBe(true);
      expect(e.source.title.length).toBeGreaterThan(0);
      expect(e.reviewedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
      const key = `${e.categoryCode}|${e.vatexCode ?? ""}`;
      expect(pairs.has(key)).toBe(false);
      pairs.add(key);
      if (e.vatexCode !== null) expect(e.vatexCode).toMatch(/^VATEX-EU-/);
    }
  });
});

describe("AC-2 rates", () => {
  it("keeps one row per rate", () => {
    expect(rates.map((r) => r.rate)).toEqual([24, 13, 6, 0]);
  });
});

describe("AC-3 myDATA map", () => {
  it("maps every listed category and code to its myDATA code", () => {
    for (const e of exemptions) {
      expect(myDataExemptionCode(e.categoryCode, e.vatexCode)).toBe(
        e.myDataCode,
      );
    }
  });

  it("returns null for a pair that is not listed", () => {
    expect(myDataExemptionCode("E", "VATEX-EU-ZZ")).toBeNull();
  });

  it("maps myDATA codes back", () => {
    expect(fromMyDataExemptionCode(4)).toEqual({
      categoryCode: "O",
      vatexCode: "VATEX-EU-O",
      reasonText: null,
    });
    expect(fromMyDataExemptionCode(8)).toEqual({
      categoryCode: "G",
      vatexCode: "VATEX-EU-G",
      reasonText: null,
    });
    expect(fromMyDataExemptionCode(14)).toEqual({
      categoryCode: "K",
      vatexCode: "VATEX-EU-IC",
      reasonText: null,
    });
    expect(fromMyDataExemptionCode(7)).toEqual({
      categoryCode: "E",
      vatexCode: null,
      reasonText: "Law 2859/2000 art. 22",
    });
  });

  it("keeps an unknown code, and the OSS codes 29 and 30, as category O with the raw number", () => {
    for (const n of [29, 30, 99]) {
      expect(fromMyDataExemptionCode(n)).toEqual({
        categoryCode: "O",
        vatexCode: null,
        reasonText: `mydata:${n}`,
      });
    }
  });

  it("round-trips 4, 8 and 14", () => {
    for (const n of [4, 8, 14]) {
      const back = fromMyDataExemptionCode(n);
      expect(myDataExemptionCode(back.categoryCode, back.vatexCode)).toBe(n);
    }
  });
});

describe("AC-4 zeroRatedLineErrors", () => {
  it("flags a 0% line only", () => {
    expect(zeroRatedLineErrors([{ taxRate: "24" }, { taxRate: "13" }])).toEqual(
      [],
    );
    expect(zeroRatedLineErrors([{ taxRate: "0" }])).toEqual([
      "vat:exemption_required",
    ]);
    expect(
      zeroRatedLineErrors([{ taxRate: "24" }, { taxRate: "0.00" }]),
    ).toEqual(["vat:exemption_required"]);
  });
});
