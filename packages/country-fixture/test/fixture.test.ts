import { describe, expect, it } from "vitest";
import { fixtureCountry } from "../src/index";

describe("fixture country", () => {
  it("has one default VAT rate that getDefaultVatRate returns", () => {
    const defaults = fixtureCountry.vatRates.filter((r) => r.isDefault);
    expect(defaults).toHaveLength(1);
    expect(fixtureCountry.getDefaultVatRate()).toBe(defaults[0].rate);
  });

  it("declares one sync integration with its outbound host", () => {
    expect(fixtureCountry.integrations.map((i) => i.kind)).toEqual(["zz-sync"]);
    expect(fixtureCountry.integrations[0].outboundHosts).toEqual([
      "sync.zz.example",
    ]);
  });

  it("checks the tax id format", () => {
    expect(fixtureCountry.validateTaxId("ZZ123456")).toBe(true);
    expect(fixtureCountry.validateTaxId("123456")).toBe(false);
  });
});
