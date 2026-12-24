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

describe("taxIdDisplay", () => {
  it.each([
    ["123456789", "GR", "EL123456789"],
    ["811111111", "DE", "DE811111111"],
    ["U12345678", "AT", "ATU12345678"],
    ["123456", "GB", "123456"],
    ["123", null, "123"],
  ])("displays %j", (number, country, expected) => {
    expect(taxIdDisplay(number, country)).toBe(expected);
  });
});
