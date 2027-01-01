import { describe, expect, it } from "vitest";
import { toDocumentLines, type FormLine } from "@/lib/invoicing/sale-lines";

const base: FormLine = {
  name: "Work",
  quantity: "2",
  unitPrice: "50.00",
  categoryCode: "S",
  taxRate: "24",
};

const line = (over: Partial<FormLine>, result: object) => ({
  over,
  expected: {
    productId: null,
    name: "Work",
    description: null,
    quantity: "2",
    unitPrice: "50.00",
    unitCode: null,
    ...result,
  },
});
const vat = (categoryCode: string, rate: string, more = {}) => ({
  taxes: [{ taxType: "vat", categoryCode, rate, ...more }],
});

const CASES: [string, ReturnType<typeof line>][] = [
  [
    "standard hour",
    line({ unitCode: "HUR" }, { unitCode: "HUR", ...vat("S", "24") }),
  ],
  [
    "rate above 0 is standard",
    line(
      { categoryCode: "E", taxRate: "13.00", unitCode: "KGM" },
      { unitCode: "KGM", ...vat("S", "13.00") },
    ),
  ],
  ["lower rate category stays", line({ categoryCode: "L" }, vat("L", "24"))],
  ["standard at 0 is zero rated", line({ taxRate: "0.00" }, vat("Z", "0.00"))],
  ["zero rated", line({ categoryCode: "Z", taxRate: "0" }, vat("Z", "0"))],
  ["exempt", line({ categoryCode: "E", taxRate: "0" }, vat("E", "0"))],
  [
    "reverse charge",
    line(
      { categoryCode: "AE", taxRate: "0" },
      vat("AE", "0", { exemptionReasonCode: "VATEX-EU-AE" }),
    ),
  ],
  ["no VAT row", line({ categoryCode: "", taxRate: "" }, { taxes: [] })],
  ["blank unit", line({ unitCode: "" }, vat("S", "24"))],
  [
    "export reason is category G",
    line(
      {
        categoryCode: "E",
        taxRate: "0",
        exemptionReasonCode: "VATEX-EU-G",
      },
      vat("G", "0", { exemptionReasonCode: "VATEX-EU-G" }),
    ),
  ],
  [
    "own text has category E",
    line(
      {
        categoryCode: "E",
        taxRate: "0",
        exemptionReasonText: "Article 22",
      },
      vat("E", "0", { exemptionReasonText: "Article 22" }),
    ),
  ],
  [
    "unknown code falls back to E",
    line(
      {
        categoryCode: "E",
        taxRate: "0",
        exemptionReasonCode: "VATEX-EU-X",
      },
      vat("E", "0", { exemptionReasonCode: "VATEX-EU-X" }),
    ),
  ],
  [
    "reason is gone when the rate is above 0",
    line(
      {
        categoryCode: "E",
        taxRate: "24",
        exemptionReasonCode: "VATEX-EU-G",
      },
      vat("S", "24"),
    ),
  ],
  [
    "exempt line with VATEX-EU-AE is category AE",
    line(
      {
        categoryCode: "E",
        taxRate: "0",
        exemptionReasonCode: "VATEX-EU-AE",
      },
      vat("AE", "0", { exemptionReasonCode: "VATEX-EU-AE" }),
    ),
  ],
  [
    "reverse charge product with a text keeps both",
    line(
      {
        categoryCode: "AE",
        taxRate: "0",
        exemptionReasonText: "Article 44",
      },
      vat("AE", "0", {
        exemptionReasonCode: "VATEX-EU-AE",
        exemptionReasonText: "Article 44",
      }),
    ),
  ],
  [
    "outside the scope has no rate",
    line(
      {
        categoryCode: "E",
        taxRate: "0",
        exemptionReasonCode: "VATEX-EU-O",
      },
      vat("O", "0", { rate: null, exemptionReasonCode: "VATEX-EU-O" }),
    ),
  ],
];

describe("toDocumentLines", () => {
  it.each(CASES)("%s", (_label, { over, expected }) => {
    expect(toDocumentLines([{ ...base, ...over }])).toStrictEqual([expected]);
  });

  it("keeps the reason of an exempt line, and has no key when empty", () => {
    const exempt = { ...base, categoryCode: "E", taxRate: "0" };
    const [kept] = toDocumentLines([
      {
        ...exempt,
        exemptionReasonCode: "VATEX-EU-132",
        exemptionReasonText: "Art 132",
      },
    ]);
    expect(kept.taxes).toStrictEqual([
      {
        taxType: "vat",
        categoryCode: "E",
        rate: "0",
        exemptionReasonCode: "VATEX-EU-132",
        exemptionReasonText: "Art 132",
      },
    ]);
    const [empty] = toDocumentLines([
      { ...exempt, exemptionReasonCode: "", exemptionReasonText: "" },
    ]);
    expect(empty.taxes).toStrictEqual([
      { taxType: "vat", categoryCode: "E", rate: "0" },
    ]);
  });

  it("adds the category's own reason to a sale, never to a bill", () => {
    const line = {
      ...base,
      categoryCode: "K",
      taxRate: "0",
      exemptionReasonText: "Own words",
    };
    expect(toDocumentLines([line])[0].taxes[0]).toMatchObject({
      categoryCode: "K",
      exemptionReasonCode: "VATEX-EU-IC",
    });
    expect(toDocumentLines([line], "bill")[0].taxes).toStrictEqual([
      {
        taxType: "vat",
        categoryCode: "K",
        rate: "0",
        exemptionReasonText: "Own words",
      },
    ]);
  });

  it("drops a reason on a taxed line", () => {
    const [l] = toDocumentLines([
      { ...base, exemptionReasonCode: "VATEX-EU-132" },
    ]);
    expect(l.taxes).toStrictEqual([
      { taxType: "vat", categoryCode: "S", rate: "24" },
    ]);
  });

  it("turns empty ids and descriptions into null, keeps text and order", () => {
    const out = toDocumentLines([
      { ...base, name: "Ä Ωμέγα", productId: "", description: "a\nb" },
      { ...base, name: "Two", description: "" },
    ]);
    expect(out.map((l) => [l.name, l.productId, l.description])).toStrictEqual([
      ["Ä Ωμέγα", null, "a\nb"],
      ["Two", null, null],
    ]);
    expect(toDocumentLines([])).toStrictEqual([]);
  });
});
