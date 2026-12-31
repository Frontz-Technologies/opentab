import { describe, expect, it } from "vitest";

import { testOrg } from "../test-utils";

describe("testOrg", () => {
  it("fills the country and the currency", () => {
    expect(testOrg({ name: "A" })).toEqual({
      name: "A",
      countryCode: "CH",
      defaultCurrency: "EUR",
    });
  });

  it("keeps given values", () => {
    expect(
      testOrg({ name: "A", countryCode: "GR", defaultCurrency: "CHF" }),
    ).toEqual({
      name: "A",
      countryCode: "GR",
      defaultCurrency: "CHF",
    });
    expect(testOrg({ countryCode: null }).countryCode).toBeNull();
  });
});
