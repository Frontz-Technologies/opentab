import { describe, expect, it } from "vitest";

import { testOrg } from "../test-utils";

describe("testOrg", () => {
  it("fills the currency", () => {
    expect(testOrg({ name: "A" })).toEqual({
      name: "A",
      defaultCurrency: "EUR",
    });
  });

  it("keeps a given currency", () => {
    expect(testOrg({ name: "A", defaultCurrency: "CHF" }).defaultCurrency).toBe(
      "CHF",
    );
  });
});
