import { describe, expect, it } from "vitest";
import { nextUpdatedAt, versionOf } from "@/lib/books/version";
import { canonicalCounterparty } from "@/lib/books/counterparty";

describe("nextUpdatedAt", () => {
  const previous = new Date(1_700_000_000_000);

  it.each([
    {
      name: "now ahead of previous",
      now: new Date(1_700_000_005_000),
      expected: new Date(1_700_000_005_000),
    },
    {
      name: "now equal to previous",
      now: new Date(1_700_000_000_000),
      expected: new Date(1_700_000_000_001),
    },
    {
      name: "now behind previous",
      now: new Date(1_699_999_995_000),
      expected: new Date(1_700_000_000_001),
    },
  ])("$name", ({ now, expected }) => {
    expect(nextUpdatedAt(previous, now)).toEqual(expected);
  });
});

describe("versionOf", () => {
  it("returns the epoch milliseconds as text", () => {
    expect(versionOf(new Date(1_700_000_000_123))).toBe("1700000000123");
  });
});

describe("canonicalCounterparty", () => {
  it.each([
    {
      name: "a prefix in the text wins over the given country",
      input: { counterpartyTaxId: "DE 811111111", counterpartyCountry: null },
      orgCountry: "GR",
      expected: { counterpartyTaxId: "811111111", counterpartyCountry: "DE" },
    },
    {
      name: "nine bare digits are Greek for a Greek organisation",
      input: { counterpartyTaxId: "811111111", counterpartyCountry: null },
      orgCountry: "GR",
      expected: { counterpartyTaxId: "811111111", counterpartyCountry: "GR" },
    },
    {
      name: "nine bare digits are not guessed for a German organisation",
      input: { counterpartyTaxId: "811111111", counterpartyCountry: null },
      orgCountry: "DE",
      expected: { counterpartyTaxId: "811111111", counterpartyCountry: null },
    },
    {
      name: "the given country wins over a guess",
      input: { counterpartyTaxId: "811111111", counterpartyCountry: "FR" },
      orgCountry: "GR",
      expected: { counterpartyTaxId: "811111111", counterpartyCountry: "FR" },
    },
    {
      name: "the EL prefix reads as GR",
      input: { counterpartyTaxId: "EL 123456783", counterpartyCountry: "DE" },
      orgCountry: "GR",
      expected: { counterpartyTaxId: "123456783", counterpartyCountry: "GR" },
    },
    {
      name: "unreadable text is kept as typed",
      input: { counterpartyTaxId: "n/a ?!", counterpartyCountry: "DE" },
      orgCountry: "GR",
      expected: { counterpartyTaxId: "n/a ?!", counterpartyCountry: "DE" },
    },
    {
      name: "a null tax ID stays null",
      input: { counterpartyTaxId: null, counterpartyCountry: "DE" },
      orgCountry: "GR",
      expected: { counterpartyTaxId: null, counterpartyCountry: "DE" },
    },
  ])("$name", ({ input, orgCountry, expected }) => {
    expect(canonicalCounterparty(input, orgCountry)).toEqual(expected);
  });

  it("leaves an absent tax ID absent and keeps other keys", () => {
    const input: { counterpartyName: string; counterpartyTaxId?: string } = {
      counterpartyName: "Acme",
    };
    const result = canonicalCounterparty(input, "GR");
    expect(result).toEqual({ counterpartyName: "Acme" });
    expect("counterpartyTaxId" in result).toBe(false);
  });
});
