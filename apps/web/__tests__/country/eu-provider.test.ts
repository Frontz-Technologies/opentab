import { describe, it, expect } from "vitest";
import { euStandardVatRate } from "@opentab/country-kit";
import { getCountryProvider } from "@/lib/country";

describe("Germany provider", () => {
  it("exposes DE facts with a 19% standard rate", () => {
    const provider = getCountryProvider("DE");
    expect(provider.code).toBe("DE");
    expect(provider.name).toBe("Germany");
    expect(provider.getDefaultVatRate()).toBe(19);
    expect(provider.vatRates).toEqual([
      { rate: 19, label: "Standard (19%)", isDefault: true },
      { rate: 0, label: "No VAT (0%)", isDefault: false },
    ]);
  });

  it("has no capabilities and no integrations", () => {
    const provider = getCountryProvider("DE");
    expect(
      Object.values(provider.capabilities).every((value) => value === false),
    ).toBe(true);
    expect(provider.integrations).toEqual([]);
  });
});

describe("Greece provider", () => {
  it("defaults to the EU standard VAT rate for 2026", () => {
    const provider = getCountryProvider("GR");
    expect(provider.getDefaultVatRate()).toBe(24);
    expect(provider.getDefaultVatRate()).toBe(euStandardVatRate("GR", 2026));
  });
});

describe("INTL fallback", () => {
  it.each<[string | null]>([["CH"], [null]])("falls back for %s", (code) => {
    const provider = getCountryProvider(code);
    expect(provider.code).toBe("INTL");
    expect(provider.getDefaultVatRate()).toBe(0);
    expect(provider.vatRates.some((rate) => rate.isDefault)).toBe(false);
  });
});
