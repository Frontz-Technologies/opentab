import { describe, expect, it } from "vitest";

import { testOrg } from "../test-utils";

describe("testOrg", () => {
  it("fills the country, the currency and the zone", () => {
    expect(testOrg({ name: "A" })).toEqual({
      name: "A",
      countryCode: "CH",
      defaultCurrency: "EUR",
      timeZone: "UTC",
    });
  });

  it("keeps given values", () => {
    expect(
      testOrg({ name: "A", countryCode: "GR", defaultCurrency: "CHF" }),
    ).toEqual({
      name: "A",
      countryCode: "GR",
      defaultCurrency: "CHF",
      timeZone: "UTC",
    });
    expect(testOrg({ countryCode: null }).countryCode).toBeNull();
  });
});
