import { describe, expect, it } from "vitest";
import { billHref, billParams } from "@/app/(app)/expenses/bill-params";

describe("the address of the expense list", () => {
  it("reads the chip, the need, the search, the days and the page", () => {
    expect(
      billParams({
        status: "paid",
        needs: "vat",
        q: " acme ",
        page: "3",
      }),
    ).toEqual({
      chip: "paid",
      needs: "vat",
      q: "acme",
      page: 3,
    });
  });

  it("reads nothing it does not know", () => {
    expect(billParams({ status: "x", needs: "y", q: ["a"] })).toEqual({
      chip: "all",
      q: "a",
      page: 1,
    });
  });

  it("stops at the last page an offset can reach", () => {
    expect(billParams({ page: "1e300" }).page).toBe(100_000);
  });

  it("builds the address back without the defaults", () => {
    expect(billHref({ chip: "all", q: "" })).toBe("/expenses");
    expect(billHref({ chip: "void", needs: "any", q: "a b" })).toBe(
      "/expenses?status=void&needs=any&q=a+b",
    );
  });
});
