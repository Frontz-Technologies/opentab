import { describe, it, expect } from "vitest";
import {
  stripVatPrefix,
  resolveCounterpartCountry,
} from "../lib/country/providers/gr/integrations/mydata/counterpart";

describe("stripVatPrefix", () => {
  it("keeps the letters of a bare French number, cuts the prefix of a full one", () => {
    expect(stripVatPrefix("FR552100554", "FR")).toBe("FR552100554");
    expect(stripVatPrefix("FR40552100554", "FR")).toBe("40552100554");
  });
  it("removes EL prefix for GR", () => {
    expect(stripVatPrefix("EL123456789", "GR")).toBe("123456789");
  });
  it("removes GR prefix for GR", () => {
    expect(stripVatPrefix("GR123456789", "GR")).toBe("123456789");
  });
  it("trims, uppercases, removes DE prefix", () => {
    expect(stripVatPrefix(" de 123456789", "DE")).toBe("123456789");
  });
  it("leaves a number without prefix unchanged", () => {
    expect(stripVatPrefix("123456789", "US")).toBe("123456789");
  });
});

describe("stripVatPrefix keeps CHE whole for Swiss parties", () => {
  it.each([
    ["CHE-123.456.789", "CHE123456789"],
    ["che 123 456 789", "CHE123456789"],
    ["CHE123456789", "CHE123456789"],
  ])("%s", (raw, expected) => {
    expect(stripVatPrefix(raw, "CH")).toBe(expected);
  });

  it("only a Swiss party is read this way", () => {
    expect(stripVatPrefix("CHE123456789", "DE")).toBe("CHE123456789");
    expect(stripVatPrefix("CH123456", "CH")).toBe("123456");
  });
});

describe("resolveCounterpartCountry", () => {
  it("contact country wins over the VAT prefix", () => {
    expect(resolveCounterpartCountry("DE", "EL123456789")).toBe("DE");
  });
  it("null country + EL vat -> GR", () => {
    expect(resolveCounterpartCountry(null, "EL123456789")).toBe("GR");
  });
  it("null country + DE vat -> DE", () => {
    expect(resolveCounterpartCountry(null, "DE123456789")).toBe("DE");
  });
  it("null country + null vat -> GR", () => {
    expect(resolveCounterpartCountry(null, null)).toBe("GR");
  });
  it("null country + 9-digit vat -> GR", () => {
    expect(resolveCounterpartCountry(null, "123456789")).toBe("GR");
  });
  it("empty string country + DE vat -> DE", () => {
    expect(resolveCounterpartCountry("", "DE123456789")).toBe("DE");
  });
  it("lowercase contact is uppercased", () => {
    expect(resolveCounterpartCountry("de", null)).toBe("DE");
  });
  it("Northern Ireland: a GB contact with an XI number is sent as GB, the number keeps its letters", () => {
    // Decided: as today, until the authority's country list is checked.
    expect(resolveCounterpartCountry("GB", "XI123456789")).toBe("GB");
    expect(stripVatPrefix("XI123456789", "GB")).toBe("XI123456789");
  });
});
