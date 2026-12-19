import { describe, it, expect } from "vitest";
import {
  computeDocument,
  totalsFromRows,
  InvalidTotalsInputError,
  type DocumentTaxInput,
  type LineInput,
  type TaxInput,
} from "@/lib/books/totals";

const vat = (rate: string, cat: string | null = "S"): TaxInput => ({
  taxType: "vat",
  categoryCode: cat,
  rate,
});

const line = (
  position: number,
  quantity: string,
  unitPrice: string,
  taxes: TaxInput[],
): LineInput => ({ position, quantity, unitPrice, taxes });

describe("computeDocument", () => {
  it("keeps withholding out of the total with VAT and takes it off the payable", () => {
    const result = computeDocument({
      currency: "EUR",
      pricesIncludeTax: false,
      lines: [
        line(1, "1", "100.00", [
          vat("24"),
          { taxType: "withholding", categoryCode: null, rate: "20" },
        ]),
      ],
    });

    expect(result.totals.lineNetTotal).toBe("100.00");
    expect(result.totals.vatTotal).toBe("24.00");
    expect(result.totals.withholdingTotal).toBe("20.00");
    expect(result.totals.taxInclusiveTotal).toBe("124.00");
    expect(result.totals.payableTotal).toBe("104.00");
    expect(result.lines[0].taxes.map((t) => t.amount)).toEqual([
      "24.00",
      "20.00",
    ]);
    expect(result.lines[0].taxes.map((t) => t.baseAmount)).toEqual([
      "100.00",
      "100.00",
    ]);
  });

  it("splits tax-inclusive prices by largest remainder; line VAT is gross minus net", () => {
    const result = computeDocument({
      currency: "EUR",
      pricesIncludeTax: true,
      lines: [
        line(1, "1", "10.00", [vat("24")]),
        line(2, "1", "10.00", [vat("24")]),
        line(3, "1", "10.00", [vat("24")]),
      ],
    });

    expect(result.lines.map((l) => l.netAmount)).toEqual([
      "8.07",
      "8.06",
      "8.06",
    ]);
    expect(result.lines.map((l) => l.taxes[0].amount)).toEqual([
      "1.93",
      "1.94",
      "1.94",
    ]);
    expect(result.totals.vatTotal).toBe("5.81");
    expect(result.totals.lineNetTotal).toBe("24.19");
    expect(result.totals.taxInclusiveTotal).toBe("30.00");
    expect(result.totals.payableTotal).toBe("30.00");
  });

  it("computes VAT on the group total and spreads it to the lines", () => {
    const result = computeDocument({
      currency: "EUR",
      pricesIncludeTax: false,
      lines: [
        line(1, "1", "0.10", [vat("24")]),
        line(2, "1", "0.10", [vat("24")]),
      ],
    });

    expect(result.lines.map((l) => l.taxes[0].amount)).toEqual([
      "0.03",
      "0.02",
    ]);
    expect(result.totals.vatTotal).toBe("0.05");
  });

  it("gives an exempt line zero VAT", () => {
    const result = computeDocument({
      currency: "EUR",
      pricesIncludeTax: false,
      lines: [line(1, "1", "50.00", [vat("0", "E")])],
    });

    expect(result.totals.vatTotal).toBe("0.00");
    expect(result.totals.taxInclusiveTotal).toBe("50.00");
  });

  it("spreads a document-level fee over the lines by net", () => {
    const result = computeDocument({
      currency: "EUR",
      pricesIncludeTax: false,
      lines: [
        line(1, "1", "30.00", [vat("0", "Z")]),
        line(2, "1", "70.00", [vat("0", "Z")]),
      ],
      documentTaxes: [{ taxType: "fee", categoryCode: null, amount: "5.00" }],
    });

    expect(result.lines.map((l) => l.taxes[1].amount)).toEqual([
      "1.50",
      "3.50",
    ]);
    expect(result.lines[0].taxes[1].baseAmount).toBe("30.00");
    expect(result.totals.otherTaxTotal).toBe("5.00");
    expect(result.totals.payableTotal).toBe("105.00");
  });

  it("puts the whole fee on the first line when all nets are zero", () => {
    const result = computeDocument({
      currency: "EUR",
      pricesIncludeTax: false,
      lines: [line(1, "0", "10.00", []), line(2, "0", "10.00", [])],
      documentTaxes: [
        { taxType: "stamp_duty", categoryCode: null, amount: "0.60" },
      ],
    });

    expect(result.lines.map((l) => l.taxes[0].amount)).toEqual([
      "0.60",
      "0.00",
    ]);
  });

  it("treats equal rates written differently as one VAT group", () => {
    const result = computeDocument({
      currency: "EUR",
      pricesIncludeTax: false,
      lines: [
        line(1, "1", "0.10", [vat("24")]),
        line(2, "1", "0.10", [vat("24.0000")]),
      ],
    });

    expect(result.totals.vatTotal).toBe("0.05");
  });

  it("refuses negative quantity, price, rate and fee", () => {
    const run = (l: LineInput, documentTaxes: DocumentTaxInput[] = []) =>
      computeDocument({
        currency: "EUR",
        pricesIncludeTax: false,
        lines: [l],
        documentTaxes,
      });

    expect(() => run(line(1, "-1", "10.00", []))).toThrow(
      InvalidTotalsInputError,
    );
    expect(() => run(line(1, "1", "-10.00", []))).toThrow(
      InvalidTotalsInputError,
    );
    expect(() => run(line(1, "1", "10.00", [vat("-24")]))).toThrow(
      InvalidTotalsInputError,
    );
    expect(() =>
      run(line(1, "1", "10.00", []), [
        { taxType: "fee", categoryCode: null, amount: "-1.00" },
      ]),
    ).toThrow(InvalidTotalsInputError);
  });

  it("refuses a document tax with more decimals than the currency has", () => {
    const run = (currency: string, amount: string) =>
      computeDocument({
        currency,
        pricesIncludeTax: false,
        lines: [line(1, "1", "10", [])],
        documentTaxes: [{ taxType: "fee", categoryCode: null, amount }],
      });

    expect(() => run("EUR", "1.234")).toThrow(InvalidTotalsInputError);
    expect(() => run("JPY", "3.60")).toThrow(InvalidTotalsInputError);
    expect(() => run("JPY", "3.00")).not.toThrow();
  });

  it("refuses a document tax when there are no lines", () => {
    expect(() =>
      computeDocument({
        currency: "EUR",
        pricesIncludeTax: false,
        lines: [],
        documentTaxes: [{ taxType: "fee", categoryCode: null, amount: "1.00" }],
      }),
    ).toThrow(InvalidTotalsInputError);
  });

  it("refuses a rate-less tax on a line other than VAT", () => {
    expect(() =>
      computeDocument({
        currency: "EUR",
        pricesIncludeTax: false,
        lines: [
          line(1, "1", "10.00", [
            { taxType: "fee", categoryCode: null, rate: null },
          ]),
        ],
      }),
    ).toThrow(InvalidTotalsInputError);
  });

  it("rounds the line net once, from quantity times price", () => {
    const result = computeDocument({
      currency: "EUR",
      pricesIncludeTax: false,
      lines: [line(1, "2.5", "3.333333", [])],
    });

    expect(result.lines[0].netAmount).toBe("8.33");
  });

  it("rounds to whole units for JPY and still prints two digits", () => {
    const result = computeDocument({
      currency: "JPY",
      pricesIncludeTax: false,
      lines: [line(1, "1", "1000", [vat("10")])],
    });

    expect(result.totals.vatTotal).toBe("100.00");
    expect(result.totals.payableTotal).toBe("1100.00");
  });

  it("refuses a line with two VAT rows", () => {
    expect(() =>
      computeDocument({
        currency: "EUR",
        pricesIncludeTax: false,
        lines: [line(1, "1", "100.00", [vat("24", "S"), vat("24", "E")])],
      }),
    ).toThrow();
  });
});

describe("totalsFromRows", () => {
  it("sums stored rows without recomputing", () => {
    const totals = totalsFromRows([
      {
        position: 1,
        netAmount: "10.00",
        taxes: [
          { ...vat("24"), baseAmount: "10.00", amount: "2.40" },
          {
            taxType: "withholding",
            categoryCode: null,
            rate: "10",
            baseAmount: "10.00",
            amount: "1.00",
          },
        ],
      },
    ]);

    expect(totals).toEqual({
      lineNetTotal: "10.00",
      taxExclusiveTotal: "10.00",
      vatTotal: "2.40",
      taxInclusiveTotal: "12.40",
      withholdingTotal: "1.00",
      otherTaxTotal: "0.00",
      payableTotal: "11.40",
    });
  });
});
