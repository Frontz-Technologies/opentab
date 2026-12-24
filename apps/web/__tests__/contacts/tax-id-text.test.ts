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
    ["ΕΛ 123456789", "DE", "ΕΛ 123456789 (DE)"],
    ["ΕΛ 123456789", null, "ΕΛ 123456789"],
  ])("%s in %s reads %s", (raw, country, text) => {
    expect(taxIdText(raw, country)).toBe(text);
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
