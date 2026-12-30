import { describe, expect, it } from "vitest";
import { creditBlock, creditLeft } from "../app/(app)/invoices/sale-credit";
import type { SaleDetail } from "../app/(app)/invoices/sale-load";

type Fields = Pick<SaleDetail, "issuer" | "status" | "credited" | "totals">;

function sale(
  credited: string,
  overrides: Partial<Pick<SaleDetail, "status" | "issuer">> = {},
): Fields {
  return {
    issuer: "opentab",
    status: "issued",
    credited,
    totals: { payableTotal: "248.00" } as Fields["totals"],
    ...overrides,
  };
}

describe("creditLeft", () => {
  it("returns the full payable total when nothing is credited", () => {
    expect(creditLeft(sale("0.00"))).toBe("248.00");
  });

  it("returns the remainder after a partial credit", () => {
    expect(creditLeft(sale("62.00"))).toBe("186.00");
  });

  it("returns 0.06 when the remainder is one cent above the full block", () => {
    expect(creditLeft(sale("247.94"))).toBe("0.06");
  });

  it("never goes below zero when credited exceeds the total", () => {
    expect(creditLeft(sale("300.00"))).toBe("0.00");
  });
});

describe("creditBlock", () => {
  it("allows a credit note for a normal issued invoice", () => {
    expect(creditBlock(sale("0.00"))).toBeNull();
  });

  it("blocks as full when the remainder is at most 5 cents", () => {
    expect(creditBlock(sale("247.95"))).toBe("full");
  });

  it("allows a credit note when the remainder is above 5 cents", () => {
    expect(creditBlock(sale("247.94"))).toBeNull();
  });

  it("blocks as full when the total is fully credited", () => {
    expect(creditBlock(sale("248.00"))).toBe("full");
    expect(creditLeft(sale("248.00"))).toBe("0.00");
  });

  it("blocks as full when the payable total is 0.00", () => {
    expect(
      creditBlock({
        ...sale("0.00"),
        totals: { payableTotal: "0.00" } as Fields["totals"],
      }),
    ).toBe("full");
  });

  it("blocks drafts", () => {
    expect(creditBlock(sale("0.00", { status: "draft" }))).toBe("draft");
  });

  it("blocks void sales", () => {
    expect(creditBlock(sale("0.00", { status: "void" }))).toBe("void");
  });

  it("blocks external sales, even drafts", () => {
    expect(creditBlock(sale("0.00", { issuer: "external" }))).toBe("external");
    expect(
      creditBlock(sale("0.00", { issuer: "external", status: "draft" })),
    ).toBe("external");
  });
});
