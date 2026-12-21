import { describe, it, expect } from "vitest";
import { greekProvider } from "../src";

describe("greekProvider", () => {
  it("has code GR", () => {
    expect(greekProvider.code).toBe("GR");
  });

  it("validates 9-digit tax ids", () => {
    expect(greekProvider.validateTaxId("123456789")).toBe(true);
    expect(greekProvider.validateTaxId("123 456 789")).toBe(true);
    expect(greekProvider.validateTaxId("12345678")).toBe(false);
    expect(greekProvider.validateTaxId("12345678a")).toBe(false);
  });

  it("exposes the default VAT rate and the rates from the table", () => {
    expect(greekProvider.getDefaultVatRate()).toBe(24);
    expect(greekProvider.vatRates.map((r) => r.rate)).toEqual([24, 13, 6, 0]);
  });

  it("maps a group to its tax code", () => {
    expect(greekProvider.mapGroupToTaxCode!("rent")).toEqual({
      taxCode: "E3_585_003",
      taxCodeLabel: "Ενοίκια",
      deductibility: "full",
    });
    expect(greekProvider.mapGroupToTaxCode!("nope")).toBeNull();
  });

  it("states the brackets of the table in the AI context", async () => {
    const text = await greekProvider.aiContext!({ orgId: "o" });
    expect(text).toContain("Greek Tax Context");
    expect(text).toContain(
      "0k-10k 9%, 10k-20k 20%, 20k-30k 26%, 30k-40k 34%, 40k-60k 39%, 60k+ 44%",
    );
  });

  it("names its tax year, stays unreviewed and has no integrations", () => {
    expect(greekProvider.taxRules).toEqual({ year: 2026, reviewedOn: null });
    expect(greekProvider.integrations).toEqual([]);
  });

  it("takes its brackets from the income tax table", () => {
    expect(greekProvider.incomeTaxBrackets!.map((b) => b.rate)).toEqual([
      0.09, 0.2, 0.26, 0.34, 0.39, 0.44,
    ]);
  });
});
