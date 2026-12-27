import { describe, expect, it } from "vitest";
import { saleFormFigures } from "@/lib/entities";

const line = (quantity: string, unitPrice: string, taxRate: string) => ({
  sortOrder: 0,
  name: "Work",
  description: "",
  quantity,
  unitPrice,
  taxRate,
});

describe("saleFormFigures", () => {
  it("rounds the VAT once over the document, not per line", () => {
    const r = saleFormFigures(
      [
        line("1", "0.10", "24"),
        line("1", "0.10", "24"),
        line("1", "0.10", "24"),
      ],
      false,
      "EUR",
    );
    expect(r.totals).toEqual({
      subtotal: "0.30",
      taxAmount: "0.07",
      total: "0.37",
    });
    expect(r.lines).toHaveLength(3);
    expect(r.errors).toBeNull();
  });

  it("splits a price that includes VAT into net and VAT", () => {
    const r = saleFormFigures([line("1", "124.00", "24")], true, "EUR");
    expect(r.totals).toEqual({
      subtotal: "100.00",
      taxAmount: "24.00",
      total: "124.00",
    });
    expect(r.lines).toEqual([{ taxAmount: "24.00", lineTotal: "124.00" }]);
  });

  it("keeps the gross total of several lines that include VAT", () => {
    const r = saleFormFigures(
      [
        line("1", "1.00", "24"),
        line("1", "1.00", "24"),
        line("1", "1.00", "24"),
      ],
      true,
      "EUR",
    );
    expect(r.totals).toEqual({
      subtotal: "2.42",
      taxAmount: "0.58",
      total: "3.00",
    });
  });

  it("adds up lines with two VAT rates", () => {
    const r = saleFormFigures(
      [line("2.5", "19.99", "24"), line("1", "10.05", "13")],
      false,
      "EUR",
    );
    expect(r.totals).toEqual({
      subtotal: "60.03",
      taxAmount: "13.31",
      total: "73.34",
    });
    expect(r.lines).toEqual([
      { taxAmount: "12.00", lineTotal: "61.98" },
      { taxAmount: "1.31", lineTotal: "11.36" },
    ]);
  });

  it("rounds to whole units in a currency without minor units", () => {
    const r = saleFormFigures([line("1", "100.50", "0")], false, "JPY");
    expect(r.totals).toEqual({
      subtotal: "101.00",
      taxAmount: "0.00",
      total: "101.00",
    });
  });

  it("does not throw on a half-typed quantity and refuses the line", () => {
    const r = saleFormFigures(
      [line("", "10.00", "24"), line("1,", "10.00", "24")],
      false,
      "EUR",
    );
    expect(r.errors).not.toBeNull();
    expect(typeof r.totals.total).toBe("string");
  });

  it("marks a line with a quantity of 0", () => {
    const r = saleFormFigures(
      [line("1", "10.00", "24"), line("0", "10.00", "24")],
      false,
      "EUR",
    );
    expect(r.errors?.rows).toEqual([undefined, ["quantity"]]);
  });

  it("refuses a line whose amount is too large", () => {
    const r = saleFormFigures(
      [line("99999999.9999", "9999999999.99", "0")],
      false,
      "EUR",
    );
    expect(r.errors?.rows[0]).toContain("amount");
  });
});
