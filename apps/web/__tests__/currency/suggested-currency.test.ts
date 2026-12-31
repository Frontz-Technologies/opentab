import { describe, it, expect } from "vitest";
import { EU_COUNTRY_CODES } from "@/lib/country/eu-codes";
import { suggestedCurrency } from "@/lib/currency/suggested-currency";

describe("suggestedCurrency", () => {
  it("every EU country has a suggestion", () => {
    for (const code of EU_COUNTRY_CODES) {
      expect(suggestedCurrency(code), code).not.toBeNull();
    }
  });

  it("Bulgaria is EUR", () => {
    expect(suggestedCurrency("BG")).toBe("EUR");
  });

  it("Denmark is DKK", () => {
    expect(suggestedCurrency("DK")).toBe("DKK");
  });

  it("a country without a suggestion gives null", () => {
    for (const code of ["JP", "XX", "", "toString"]) {
      expect(suggestedCurrency(code)).toBeNull();
    }
  });
});
