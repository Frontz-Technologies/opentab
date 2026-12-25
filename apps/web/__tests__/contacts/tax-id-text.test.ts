import { describe, expect, it } from "vitest";
import { taxIdText } from "@/lib/contacts";
import { normalizeTaxId } from "@/lib/documents";
import { toSourceRecord } from "@/lib/country/providers/gr/integrations/mydata/inbound/mapper";
import { buildCounterpart } from "@/lib/country/providers/gr/integrations/mydata/counterpart";
import { invoice } from "./../helpers/mydata-sync-fixtures";

describe("taxIdText", () => {
  it.each([
    ["811111111", "DE", "DE811111111"],
    ["DE811111111", "DE", "DE811111111"],
    ["123456789", "GR", "EL123456789"],
    ["EL123456789", "GR", "EL123456789"],
    ["U12345678", "AT", "ATU12345678"],
    ["123456", "GB", "GB123456"],
    ["", "DE", ""],
    // Text a document carries stays text when it cannot be read.
    ["Δ12 345", "DE", "Δ12 345 (DE)"],
    ["Δ12 345", null, "Δ12 345"],
    // The Greek prefix and the label people write in front are read.
    ["ΕΛ 123456789", "DE", "EL123456789"],
    ["ΑΦΜ: 123456789", "GR", "EL123456789"],
  ])("%s in %s reads %s", (raw, country, text) => {
    expect(taxIdText(raw, country)).toBe(text);
  });
});

describe("taxIdText for an organisation's own country", () => {
  it.each([
    ["123456789", "GR", "GR", "123456789"],
    ["EL123456789", "GR", "GR", "123456789"],
    ["811111111", "DE", "GR", "DE811111111"],
    ["123456789", "GR", "DE", "EL123456789"],
  ])("%s of %s for an organisation in %s reads %s", (raw, c, org, text) => {
    expect(taxIdText(raw, c, org)).toBe(text);
  });

  it("the issued-invoice import writes the bare number for a Greek client", () => {
    const sent = toSourceRecord(
      invoice("400000000000002", {
        counterpartVat: "123456789",
        counterpartCountry: "GR",
      }),
      "transmitted",
    ).counterpartyTaxId;
    expect(sent).toBe("123456789");
  });
});

describe("a party of myDATA and the text kept on older documents", () => {
  const source = (vat: string, country: string) =>
    toSourceRecord(
      invoice("400000000000001", {
        counterpartVat: vat,
        counterpartCountry: country,
      }),
      "transmitted",
    );

  it("811111111 with DE is the party an older snapshot calls DE811111111", () => {
    const sent = source("811111111", "DE").counterpartyTaxId ?? "";
    expect(normalizeTaxId(sent, "GR")).toBe(
      normalizeTaxId("DE811111111", "GR"),
    );
  });

  it("a Greek party is the same for a Greek organisation with or without the prefix", () => {
    const sent = source("123456789", "GR").counterpartyTaxId ?? "";
    expect(normalizeTaxId(sent, "GR")).toBe(normalizeTaxId("123456789", "GR"));
  });
});

describe("the XML of a counterpart keeps the bare number", () => {
  const party = (contactVatNumber: string) => ({
    contactVatNumber,
    contactName: "Client",
    contactPostalCode: null,
    contactCity: null,
  });

  it("Greek: the prefix of the shown tax ID is taken off", () => {
    expect(buildCounterpart(party("EL123456789"), "GR")).toEqual({
      vatNumber: "123456789",
      country: "GR",
      branch: 0,
    });
  });

  it("Austrian numbers that start with a letter lose only the country", () => {
    expect(buildCounterpart(party("ATU12345678"), "AT")?.vatNumber).toBe(
      "U12345678",
    );
  });
});
