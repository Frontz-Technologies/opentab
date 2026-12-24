import fc from "fast-check";
import { describe, it, expect } from "vitest";
import { Money, computeDocument, sumAmounts } from "@/lib/books";
import {
  blockWrongTotals,
  documentAmounts,
  type TotalLine,
} from "@/lib/import/core/document-total";
import type { RowResult } from "@/lib/import/core/types";
import en from "../../messages/en.json";
import el from "../../messages/el.json";
import es from "../../messages/es.json";

const line = (
  quantity: string,
  unitPrice: string,
  taxRate: string,
): TotalLine => ({ quantity, unitPrice, taxRate });

const sum = (xs: { taxAmount: string; lineTotal: string }[]) => ({
  tax: sumAmounts(xs.map((x) => x.taxAmount)),
  total: sumAmounts(xs.map((x) => x.lineTotal)),
});

describe("documentAmounts", () => {
  it("accepts a total that equals the lines taxed one by one", () => {
    const r = documentAmounts(
      [line("1", "100.00", "24"), line("2", "10.00", "13")],
      "146.60",
      "EUR",
    );
    expect(r.matches).toBe(true);
    expect(r.lines.map((l) => l.taxAmount)).toEqual(["24.00", "2.60"]);
  });

  it("accepts VAT rounded once per document and spreads the cents", () => {
    // Per line: 0.024 rounds to 0.02 twice, so the lines add up to 0.24.
    // Per document: 0.048 rounds to 0.05, so the file says 0.25.
    const r = documentAmounts(
      [line("1", "0.10", "24"), line("1", "0.10", "24")],
      "0.25",
      "EUR",
    );
    expect(r.matches).toBe(true);
    expect(sum(r.lines)).toEqual({ tax: "0.05", total: "0.25" });
  });

  it("refuses any other difference and reports what the lines add up to", () => {
    const lines = [line("1", "100.00", "24"), line("1", "50.00", "24")];
    const off = documentAmounts(lines, "185.00", "EUR");
    expect(off.matches).toBe(false);
    expect(off.linesTotal).toBe("186.00");
    // A cent off in either direction, and a total after withholding tax.
    for (const total of ["186.01", "185.99", "100.00", "0"]) {
      expect(documentAmounts(lines, total, "EUR").matches, total).toBe(false);
    }
  });

  it("rounds yen to whole units once per document", () => {
    // Per line 16.50 + 15.40; per document net 29, VAT 2.90 rounds to 3.
    const r = documentAmounts(
      [line("1", "15", "10"), line("1", "14", "10")],
      "32",
      "JPY",
    );
    expect(r.matches).toBe(true);
    expect(sum(r.lines)).toEqual({ tax: "3.00", total: "32.00" });
  });

  it("holds for any 1 to 5 lines, rates, 4-decimal prices, EUR and JPY", () => {
    const money = (digits: number) =>
      fc
        .tuple(fc.integer({ min: 0, max: 200000 }), fc.constant(digits))
        .map(([n, d]) => (n / 10 ** d).toFixed(d));
    const lineArb = fc.record({
      quantity: money(4),
      unitPrice: money(4),
      taxRate: fc.constantFrom("0", "6", "13", "24", "25.5", "7.25"),
    });
    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 1, maxLength: 5 }),
        fc.constantFrom("EUR", "JPY"),
        (lines, currency) => {
          const doc = computeDocument({
            currency,
            pricesIncludeTax: false,
            lines: lines.map((l, i) => ({
              position: i + 1,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              taxes: [{ taxType: "vat", categoryCode: null, rate: l.taxRate }],
            })),
          }).totals;
          const r = documentAmounts(lines, doc.taxInclusiveTotal, currency);
          const got = sum(r.lines);
          return (
            r.matches &&
            new Money(got.total).eq(doc.taxInclusiveTotal) &&
            !documentAmounts(
              lines,
              new Money(doc.taxInclusiveTotal).plus(1000).toFixed(2),
              currency,
            ).matches
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("blockWrongTotals", () => {
  const row = (
    rowNumber: number,
    key: string,
    total: string,
    unitPrice: string,
  ): RowResult<Record<string, unknown>> => ({
    kind: "ok",
    rowNumber,
    idempotencyKey: key,
    data: {
      total,
      currencyCode: "EUR",
      quantity: "1",
      unitPrice,
      taxRate: "0",
    },
  });
  const fileRows = [{ a: "1" }, { a: "2" }, { a: "3" }, { a: "4" }];
  const written = (rs: Record<string, unknown>[]) => ({
    header: rs[0],
    lines: rs as unknown as TotalLine[],
  });
  const text = (file: string, lines: string) => `${file} vs ${lines}`;

  it("blocks every row of a document whose lines differ, naming both amounts", () => {
    const out = blockWrongTotals(
      [row(2, "k1", "100.00", "60"), row(3, "k1", "100.00", "30")],
      fileRows,
      new Set(),
      written,
      text,
    );
    expect(out.map((r) => r.kind)).toEqual(["blocked", "blocked"]);
    expect(out[0]).toMatchObject({ messages: ["100.00 vs 90.00"] });
    expect(out[1]).toMatchObject({ rowNumber: 3, raw: { a: "2" } });
  });

  it("keeps a document that adds up and one already saved", () => {
    const rows = [
      row(2, "ok", "90.00", "60"),
      row(3, "ok", "90.00", "30"),
      row(4, "saved", "5.00", "1"),
    ];
    const out = blockWrongTotals(
      rows,
      fileRows,
      new Set(["saved"]),
      written,
      text,
    );
    expect(out).toEqual(rows);
  });

  it("names both amounts, and the usual reasons in English", () => {
    for (const messages of [en, el, es]) {
      const m = messages.import.errorDocumentTotalDiffers;
      expect(m).toContain("{file}");
      expect(m).toContain("{lines}");
    }
    for (const word of ["withholding", "discount", "VAT"]) {
      expect(en.import.errorDocumentTotalDiffers).toContain(word);
    }
  });
});
