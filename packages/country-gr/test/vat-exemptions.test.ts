import { describe, it, expect } from "vitest";
import { taxTableFor, validateTaxTable } from "@opentab/country-kit";
import {
  vatTable,
  vatExemptionsTable,
  VAT_EXEMPTION_CATEGORIES,
  SOURCE_HOSTS,
} from "../src/tax-tables";
import {
  myDataExemptionCode,
  fromMyDataExemptionCode,
  lineExemptionCode,
  zeroRatedLineErrors,
} from "../src/mydata";

const { rates } = taxTableFor(vatTable, 2026).values;
const entry = taxTableFor(vatExemptionsTable, 2026);
const { exemptions, myDataCodes } = entry.values;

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
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
      const key = `${e.categoryCode}|${e.vatexCode ?? ""}`;
      expect(pairs.has(key)).toBe(false);
      pairs.add(key);
      if (e.vatexCode !== null) expect(e.vatexCode).toMatch(/^VATEX-EU-/);
    }
  });
});

describe("exemptions are their own sourced table", () => {
  it("validates with an official source host and a review date", () => {
    expect(vatExemptionsTable.id).toBe("gr.vat-exemptions");
    expect(() =>
      validateTaxTable(vatExemptionsTable, "2026-12-31"),
    ).not.toThrow();
    for (const source of entry.sources) {
      const url = new URL(source.url);
      expect(SOURCE_HOSTS).toContain(url.host.replace(/^www\./, ""));
    }
    const titles = entry.sources.map((s) => s.title).join("\n");
    expect(titles).toContain("v1.0.9");
    expect(titles).toContain("VATEX");
    expect(entry.reviewedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("leaves the vat table with rates only", () => {
    expect(Object.keys(taxTableFor(vatTable, 2026).values)).toEqual(["rates"]);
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

  it("lists all 31 official codes once, each with a group", () => {
    expect(myDataCodes.map((c) => c.code)).toEqual(
      Array.from({ length: 31 }, (_, i) => i + 1),
    );
    for (const c of myDataCodes) {
      expect(c.description.length).toBeGreaterThan(0);
      expect(["listed", "oss", "unconfirmed"]).toContain(c.group);
    }
    const listed = myDataCodes.filter((c) => c.group === "listed");
    expect(listed.map((c) => c.code)).toEqual([4, 7, 8, 14]);
    expect(new Set(exemptions.map((e) => e.myDataCode))).toEqual(
      new Set(listed.map((c) => c.code)),
    );
  });

  it("keeps the OSS and IOSS codes 29, 30 and 31 as category O with the raw number", () => {
    for (const n of [29, 30, 31]) {
      expect(fromMyDataExemptionCode(n)).toEqual({
        categoryCode: "O",
        vatexCode: null,
        reasonText: `mydata:${n}`,
      });
    }
  });

  it("keeps every other official code as exempt (E) with the raw number", () => {
    const others = myDataCodes.filter((c) => c.group === "unconfirmed");
    expect(others.length).toBe(24);
    for (const { code } of others) {
      expect(fromMyDataExemptionCode(code)).toEqual({
        categoryCode: "E",
        vatexCode: null,
        reasonText: `mydata:${code}`,
      });
    }
  });

  it("keeps a code outside the official list as exempt (E) with the raw number", () => {
    for (const n of [0, 32, 99]) {
      expect(fromMyDataExemptionCode(n)).toEqual({
        categoryCode: "E",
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

describe("lineExemptionCode", () => {
  it("gives the myDATA code of a 0% line with a listed reason", () => {
    expect(
      lineExemptionCode({
        taxRate: "0",
        vatCategoryCode: "G",
        exemptionReasonCode: "VATEX-EU-G",
      }),
    ).toBe(8);
    expect(
      lineExemptionCode({
        taxRate: "0",
        vatCategoryCode: "K",
        exemptionReasonCode: "VATEX-EU-IC",
      }),
    ).toBe(14);
    expect(
      lineExemptionCode({
        taxRate: "0",
        vatCategoryCode: "O",
        exemptionReasonCode: "VATEX-EU-O",
      }),
    ).toBe(4);
  });

  it("gives null when the line is not 0% or has no listed reason", () => {
    expect(
      lineExemptionCode({
        taxRate: "24.00",
        vatCategoryCode: "G",
        exemptionReasonCode: "VATEX-EU-G",
      }),
    ).toBeNull();
    expect(
      lineExemptionCode({ taxRate: "0", vatCategoryCode: "E" }),
    ).toBeNull();
    expect(
      lineExemptionCode({
        taxRate: "0",
        vatCategoryCode: "E",
        exemptionReasonCode: "VATEX-EU-ZZ",
      }),
    ).toBeNull();
  });
});

describe("AC-4 zeroRatedLineErrors", () => {
  it("flags a 0% line only", () => {
    expect(zeroRatedLineErrors([{ taxRate: "24" }, { taxRate: "13" }])).toEqual(
      [],
    );
    expect(zeroRatedLineErrors([{ taxRate: "0" }])).toEqual([
      "vat:exemption_required:1",
    ]);
    expect(
      zeroRatedLineErrors([{ taxRate: "24" }, { taxRate: "0.00" }]),
    ).toEqual(["vat:exemption_required:2"]);
  });

  it("accepts a 0% line with a listed reason and flags one without", () => {
    const ok = {
      taxRate: "0",
      vatCategoryCode: "G",
      exemptionReasonCode: "VATEX-EU-G",
    };
    expect(zeroRatedLineErrors([ok])).toEqual([]);
    expect(zeroRatedLineErrors([ok, { taxRate: "0" }])).toEqual([
      "vat:exemption_required:2",
    ]);
  });

  it("names every line that has no usable reason", () => {
    expect(
      zeroRatedLineErrors([
        { taxRate: "0" },
        { taxRate: "24" },
        { taxRate: "0" },
      ]),
    ).toEqual(["vat:exemption_required:1,3"]);
  });
});
