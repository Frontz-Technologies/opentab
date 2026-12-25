import { describe, expect, it } from "vitest";
import { canonicalTaxId, taxIdDisplay } from "@/lib/contacts/tax-id";

describe("canonicalTaxId", () => {
  it.each([
    ["", null, null],
    ["   ", null, null],
    ["  - / .  ", "GR", "DE"],
    ["...", null, "GR"],
  ])("returns null for empty input %j", (raw, country, orgCountry) => {
    expect(canonicalTaxId(raw, country, orgCountry)).toBeNull();
  });

  it.each([
    ["EL 123 456 789", null, "GR", { number: "123456789", country: "GR" }],
    ["GR123456789", null, "GR", { number: "123456789", country: "GR" }],
    ["el123456789", null, "DE", { number: "123456789", country: "GR" }],
    ["DE811111111", null, "GR", { number: "811111111", country: "DE" }],
    ["811111111", "DE", "GR", { number: "811111111", country: "DE" }],
    ["AT U12345678", null, "GR", { number: "U12345678", country: "AT" }],
    ["ATU12345678", null, null, { number: "U12345678", country: "AT" }],
    ["U12345678", "AT", "GR", { number: "U12345678", country: "AT" }],
    ["DE811111111", "GR", "GR", { number: "811111111", country: "DE" }],
    ["123456789", null, "GR", { number: "123456789", country: "GR" }],
    ["123456789", null, "DE", { number: "123456789", country: null }],
    ["123456789", null, null, { number: "123456789", country: null }],
    ["123456789", "GR", "DE", { number: "123456789", country: "GR" }],
    ["123456789", "EL", "DE", { number: "123456789", country: "GR" }],
    ["123456", "GB", "GR", { number: "123456", country: "GB" }],
    ["123456", "X", "GR", { number: "123456", country: null }],
    ["123456", "123", "GR", { number: "123456", country: null }],
  ])("canonicalizes %j", (raw, country, orgCountry, expected) => {
    expect(canonicalTaxId(raw, country, orgCountry)).toEqual(expected);
  });
});

describe("canonicalTaxId: prefixes outside the EU and look-alike letters", () => {
  it.each([
    ["GB123456789", null, "GR", { number: "123456789", country: "GB" }],
    ["GB 123 4567 89", null, "GR", { number: "123456789", country: "GB" }],
    ["XI123456789", null, "GR", { number: "123456789", country: "XI" }],
    [
      "CHE-123.456.789 MWST",
      null,
      "GR",
      { number: "CHE123456789MWST", country: "CH" },
    ],
    // Greek capitals that look Latin read as the Latin letter.
    ["ΒΕ0123456789", null, "GR", { number: "0123456789", country: "BE" }],
    ["ΑΤU12345678", null, "GR", { number: "U12345678", country: "AT" }],
    ["ΕL123456789", null, "GR", { number: "123456789", country: "GR" }],
  ])("reads %j", (raw, country, orgCountry, expected) => {
    expect(canonicalTaxId(raw, country, orgCountry)).toEqual(expected);
  });

  it.each(["ΛΜ123456789", "123Δ456", "12é3456", "123456789 ✓"])(
    "does not read %j: a letter that is not a look-alike is never dropped",
    (raw) => {
      expect(canonicalTaxId(raw, null, "GR")).toBeNull();
    },
  );
});

describe("canonicalTaxId: what main reads today stays readable", () => {
  it.each([
    ["ΕΛ123456789", null, { number: "123456789", country: "GR" }],
    ["ΑΦΜ 123456789", "GR", { number: "123456789", country: "GR" }],
    ["AFM: 123456789", "DE", { number: "123456789", country: "DE" }],
    [
      "EL\u200b123\u2011456\u202f789",
      null,
      { number: "123456789", country: "GR" },
    ],
  ])("%j", (raw, country, expected) => {
    expect(canonicalTaxId(raw, country, "GR")).toEqual(expected);
  });
});

describe("taxIdDisplay", () => {
  it.each([
    ["123456789", "GR", "EL123456789"],
    ["811111111", "DE", "DE811111111"],
    ["U12345678", "AT", "ATU12345678"],
    ["123456789", "GB", "GB123456789"],
    ["123456789", "XI", "XI123456789"],
    ["CHE123456789MWST", "CH", "CHE123456789MWST"],
    ["123", null, "123"],
  ])("displays %j", (number, country, expected) => {
    expect(taxIdDisplay(number, country)).toBe(expected);
  });
});

describe("canonicalTaxId: a stated country that differs from the prefix", () => {
  it.each([
    // The letters are not a prefix: the rest does not fit that country's VAT format.
    ["FRRMRA80A01H501X", "IT", { number: "FRRMRA80A01H501X", country: "IT" }],
    ["ROMJ800101AB1", "MX", { number: "ROMJ800101AB1", country: "MX" }],
    // A prefix whose rest fits is still read as a prefix.
    ["DE811111111", "FR", { number: "811111111", country: "DE" }],
    ["EL 123456783", "DE", { number: "123456783", country: "GR" }],
    ["GB123456789", "IE", { number: "123456789", country: "GB" }],
    // Austria: U and eight digits fit, seven do not.
    ["ATU12345678", "DE", { number: "U12345678", country: "AT" }],
    ["ATU1234567", "DE", { number: "ATU1234567", country: "DE" }],
    // The same prefix as the stated country is always cut.
    ["FRDE123456789", "FR", { number: "DE123456789", country: "FR" }],
    ["FRRMRA80A01H501X", "FR", { number: "RMRA80A01H501X", country: "FR" }],
    // No stated country: the prefix is read as before.
    ["FRRMRA80A01H501X", null, { number: "RMRA80A01H501X", country: "FR" }],
  ])("%j with %j", (raw, country, expected) => {
    expect(canonicalTaxId(raw, country, "GR")).toEqual(expected);
  });

  it.each([
    ["FRRMRA80A01H501X", "IT"],
    ["ROMJ800101AB1", "MX"],
    ["DE123456789", "FR"],
    ["123456783", "GR"],
    ["811111111", "DE"],
  ])("sending back what get returned changes nothing: %j / %j", (n, c) => {
    const shown = taxIdDisplay(n, c, "GR");
    expect(canonicalTaxId(shown, c, "GR")).toEqual({ number: n, country: c });
  });
});
