import { describe, expect, it } from "vitest";
import { decidePriceBasis } from "@/lib/expenses/price-basis";

type Line = [string, string, string | null];
type Row = [
  number,
  string,
  Line[],
  string | null,
  string | null,
  string | null,
  "inclusive" | "exclusive" | "unclear",
];

const L = (rows: Line[]) =>
  rows.map(([quantity, unitPrice, taxRate]) => ({
    quantity,
    unitPrice,
    taxRate,
  }));

const rows: Row[] = [
  [
    1,
    "two rates",
    [
      ["1", "5.00", "24"],
      ["1", "3.20", "13"],
    ],
    "8.20",
    null,
    null,
    "inclusive",
  ],
  [
    2,
    "summary printed",
    [
      ["1", "5.00", "24"],
      ["1", "3.20", "13"],
    ],
    "8.20",
    "6.86",
    "1.34",
    "inclusive",
  ],
  [
    3,
    "total read as net too",
    [
      ["1", "5.00", "24"],
      ["1", "3.20", "13"],
    ],
    "8.20",
    "8.20",
    "1.34",
    "inclusive",
  ],
  [
    4,
    "before VAT",
    [
      ["1", "21.16", "24"],
      ["1", "9.73", "24"],
      ["1", "5.40", "24"],
    ],
    "45.00",
    null,
    null,
    "exclusive",
  ],
  [
    5,
    "total equals net",
    [["1", "100.00", "24"]],
    "100",
    "100",
    "24",
    "exclusive",
  ],
  [
    6,
    "same, net not read",
    [["1", "100.00", "24"]],
    "100",
    null,
    "24",
    "unclear",
  ],
  [7, "same, no rate", [["1", "100.00", null]], "100", "100", "24", "unclear"],
  [8, "rate misread", [["1", "100.00", "13"]], "100", "100", "24", "unclear"],
  [9, "tax withheld", [["1", "100.00", "24"]], "104", "100", "24", "exclusive"],
  [10, "no rate", [["1", "12.00", null]], "12.00", null, null, "inclusive"],
  [
    11,
    "no rate, VAT printed",
    [["1", "100.00", null]],
    "124",
    "100",
    "24",
    "exclusive",
  ],
  [
    12,
    "tiny price, VAT included",
    [["100", "0.10", "6"]],
    "10.49",
    "9.90",
    "0.59",
    "unclear",
  ],
  [
    13,
    "tiny price, before VAT",
    [["100", "0.02", "24"]],
    "1.87",
    "1.51",
    "0.36",
    "unclear",
  ],
  [14, "tiny, no rate", [["100", "0.02", null]], "1.87", null, null, "unclear"],
  [
    15,
    "both fit, exclusive to the cent",
    [["100", "0.10", "6"]],
    "10.60",
    null,
    null,
    "exclusive",
  ],
  [
    16,
    "both fit, inclusive to the cent",
    [["100", "0.10", "6"]],
    "10.00",
    null,
    null,
    "inclusive",
  ],
  [
    17,
    "everything at 0%",
    [["100", "0.10", "0"]],
    "10.20",
    null,
    null,
    "inclusive",
  ],
  [18, "fuel", [["35.21", "1.79", "24"]], "62.99", null, null, "inclusive"],
  [
    19,
    "fuel, no rate",
    [["35.21", "1.79", null]],
    "62.99",
    null,
    null,
    "inclusive",
  ],
  [
    20,
    "tip",
    [
      ["1", "36.00", "13"],
      ["1", "4.00", "0"],
    ],
    "40.00",
    null,
    null,
    "inclusive",
  ],
  [
    21,
    "stamp duty",
    [
      ["1", "100.00", "24"],
      ["1", "3.60", "0"],
    ],
    "127.60",
    null,
    null,
    "exclusive",
  ],
  [
    22,
    "neither fits",
    [
      ["1", "5.00", "24"],
      ["1", "3.20", "13"],
    ],
    "9.00",
    null,
    null,
    "unclear",
  ],
  [23, "no total", [["1", "100.00", "24"]], null, "100", "24", "exclusive"],
  [24, "nothing printed", [["1", "100.00", "24"]], null, null, null, "unclear"],
  [25, "total only", [], "45.00", null, null, "inclusive"],
  [26, "price not read", [["1", "0.00", "24"]], "45.00", null, null, "unclear"],
  [
    27,
    "just inside tolerance",
    [["1", "10.00", "24"]],
    "10.02",
    null,
    null,
    "inclusive",
  ],
  [28, "just outside", [["1", "10.00", "24"]], "10.03", null, null, "unclear"],
  [
    29,
    "discount",
    [
      ["1", "10.00", "24"],
      ["1", "4.00", "24"],
      ["1", "-2.00", "24"],
    ],
    "12.00",
    null,
    null,
    "inclusive",
  ],
  [30, "credit note", [["1", "38.00", "24"]], "47.12", null, null, "exclusive"],
];

describe("decidePriceBasis", () => {
  it.each(rows)("#%d %s", (_n, _name, lines, T, N, V, expected) => {
    expect(
      decidePriceBasis({
        lines: L(lines),
        totalAmount: T,
        netAmount: N,
        vatAmount: V,
      }),
    ).toBe(expected);
  });
});
