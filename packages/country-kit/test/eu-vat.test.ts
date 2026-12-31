import { describe, it, expect } from "vitest";
import { euStandardVatRate, euVatTable, validateTaxTable } from "../src";

const TODAY = new Date().toISOString().slice(0, 10);

describe("euStandardVatRate", () => {
  it.each([
    { code: "AT", rate: 20 },
    { code: "BE", rate: 21 },
    { code: "BG", rate: 20 },
    { code: "CY", rate: 19 },
    { code: "CZ", rate: 21 },
    { code: "DE", rate: 19 },
    { code: "DK", rate: 25 },
    { code: "EE", rate: 24 },
    { code: "ES", rate: 21 },
    { code: "FI", rate: 25.5 },
    { code: "FR", rate: 20 },
    { code: "GR", rate: 24 },
    { code: "HR", rate: 25 },
    { code: "HU", rate: 27 },
    { code: "IE", rate: 23 },
    { code: "IT", rate: 22 },
    { code: "LT", rate: 21 },
    { code: "LU", rate: 17 },
    { code: "LV", rate: 21 },
    { code: "MT", rate: 18 },
    { code: "NL", rate: 21 },
    { code: "PL", rate: 23 },
    { code: "PT", rate: 23 },
    { code: "RO", rate: 21 },
    { code: "SE", rate: 25 },
    { code: "SI", rate: 22 },
    { code: "SK", rate: 23 },
  ])("$code at $rate% in 2026", ({ code, rate }) => {
    expect(euStandardVatRate(code, 2026)).toBe(rate);
  });

  it.each(["CH", "GB", "XX", "", "toString"])("returns null for %s", (code) => {
    expect(euStandardVatRate(code, 2026)).toBeNull();
  });

  it("returns null for a year the table does not cover", () => {
    expect(euStandardVatRate("DE", 2020)).toBeNull();
  });
});

describe("euVatTable", () => {
  it("has one entry covering all 27 member states", () => {
    expect(Object.keys(euVatTable.entries[0].values.rates).length).toBe(27);
  });

  it("passes validation", () => {
    expect(() => validateTaxTable(euVatTable, TODAY)).not.toThrow();
  });

  it("sources every entry from europa.eu over https", () => {
    for (const entry of euVatTable.entries) {
      for (const source of entry.sources) {
        const url = new URL(source.url);
        expect(url.protocol).toBe("https:");
        expect(url.host).toBe("europa.eu");
      }
    }
  });
});
