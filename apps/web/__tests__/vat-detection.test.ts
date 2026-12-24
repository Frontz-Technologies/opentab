import { describe, it, expect } from "vitest";
import {
  detectCountryFromTaxId,
  slugify,
  generateUniqueSlug,
} from "@/lib/utils";

describe("detectCountryFromTaxId", () => {
  it("detects Greek AFM (9 digits)", () => {
    expect(detectCountryFromTaxId("123456789", "GR")).toBe("GR");
  });
  it("detects Greek AFM with spaces", () => {
    expect(detectCountryFromTaxId(" 123456789 ", "GR")).toBe("GR");
  });
  it("reads nine bare digits as Greek only for a Greek organisation", () => {
    expect(detectCountryFromTaxId("123456789", "DE")).toBeNull();
    expect(detectCountryFromTaxId("123456789", null)).toBeNull();
    expect(detectCountryFromTaxId("123456789", "EL")).toBe("GR");
  });
  it("reads nine bare digits as Greek only for a Greek organisation", () => {
    expect(detectCountryFromTaxId("123456789", "DE")).toBeNull();
    expect(detectCountryFromTaxId("123456789", null)).toBeNull();
    expect(detectCountryFromTaxId("123456789", "EL")).toBe("GR");
  });
  it("detects EU VAT with country prefix", () => {
    expect(detectCountryFromTaxId("DE123456789", "GR")).toBe("DE");
    expect(detectCountryFromTaxId("FR12345678901", "GR")).toBe("FR");
    expect(detectCountryFromTaxId("IT12345678901", "GR")).toBe("IT");
  });
  it("returns null for unrecognized formats", () => {
    expect(detectCountryFromTaxId("12345", "GR")).toBeNull();
    expect(detectCountryFromTaxId("ABC123", "GR")).toBeNull();
    expect(detectCountryFromTaxId("", "GR")).toBeNull();
  });
  it("does not detect non-EU prefixes", () => {
    expect(detectCountryFromTaxId("US123456789", "GR")).toBeNull();
  });
  it('maps Greek VIES prefix "EL" to ISO country code "GR"', () => {
    expect(detectCountryFromTaxId("EL123456783", "GR")).toBe("GR");
    expect(detectCountryFromTaxId("EL 123 456 783", "GR")).toBe("GR");
    expect(detectCountryFromTaxId("el123456783", "GR")).toBe("GR");
  });
});

describe("slugify", () => {
  it("converts to lowercase kebab-case", () => {
    expect(slugify("My Company")).toBe("my-company");
    expect(slugify("John's Company")).toBe("johns-company");
    expect(slugify("  Spaces  Everywhere  ")).toBe("spaces-everywhere");
  });
});

describe("generateUniqueSlug", () => {
  it("generates a slug with random suffix", () => {
    const slug = generateUniqueSlug("Test Company");
    expect(slug).toMatch(/^test-company-[a-f0-9]{8}$/);
  });
});
