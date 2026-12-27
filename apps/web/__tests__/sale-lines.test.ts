import { describe, expect, it } from "vitest";
import { toDocumentLines, type FormLine } from "@/lib/invoicing/sale-lines";

const base: FormLine = {
  name: "Work",
  quantity: "2",
  unitPrice: "50.00",
  taxCategory: "standard",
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
    line({ unit: "hour" }, { unitCode: "HUR", ...vat("S", "24") }),
  ],
  [
    "reduced kg",
    line(
      { taxCategory: "reduced", taxRate: "13.00", unit: "kg" },
      { unitCode: "KGM", ...vat("S", "13.00") },
    ),
  ],
  [
    "exempt at rate 24 is standard",
    line({ taxCategory: "exempt", unit: "" }, vat("S", "24")),
  ],
  [
    "zero rated item",
    line(
      { taxCategory: "zero_rated", taxRate: "0", unit: "item" },
      { unitCode: "C62", ...vat("Z", "0") },
    ),
  ],
  [
    "unknown unit stays in the name",
    line(
      { taxRate: "0.00", unit: "box" },
      { name: "Work (box)", ...vat("Z", "0.00") },
    ),
  ],
  [
    "exempt day",
    line(
      { taxCategory: "exempt", taxRate: "0", unit: "day" },
      { unitCode: "DAY", ...vat("E", "0") },
    ),
  ],
  [
    "reverse charge service",
    line(
      { taxCategory: "reverse_charge", taxRate: "0", unit: "service" },
      {
        unitCode: "E48",
        ...vat("AE", "0", { exemptionReasonCode: "VATEX-EU-AE" }),
      },
    ),
  ],
  ["blank unit", line({ unit: "  " }, vat("S", "24"))],
  [
    "padded unit",
    line({ unit: " hour " }, { unitCode: "HUR", ...vat("S", "24") }),
  ],
  [
    "prototype word",
    line({ unit: "toString" }, { name: "Work (toString)", ...vat("S", "24") }),
  ],
  [
    "stored unit code kept",
    line({ unit: "", unitCode: "MON" }, { unitCode: "MON", ...vat("S", "24") }),
  ],
  [
    "stored unit code wins",
    line(
      { unit: "box", unitCode: "MON" },
      { unitCode: "MON", ...vat("S", "24") },
    ),
  ],
  [
    "export reason is category G",
    line(
      {
        taxCategory: "exempt",
        taxRate: "0",
        unit: "",
        exemptionReasonCode: "VATEX-EU-G",
      },
      vat("G", "0", { exemptionReasonCode: "VATEX-EU-G" }),
    ),
  ],
  [
    "own text has category E",
    line(
      {
        taxCategory: "exempt",
        taxRate: "0",
        unit: "",
        exemptionReasonText: "Article 22",
      },
      vat("E", "0", { exemptionReasonText: "Article 22" }),
    ),
  ],
  [
    "unknown code falls back to E",
    line(
      {
        taxCategory: "exempt",
        taxRate: "0",
        unit: "",
        exemptionReasonCode: "VATEX-EU-X",
      },
      vat("E", "0", { exemptionReasonCode: "VATEX-EU-X" }),
    ),
  ],
  [
    "reason is gone when the rate is above 0",
    line(
      {
        taxCategory: "exempt",
        taxRate: "24",
        unit: "",
        exemptionReasonCode: "VATEX-EU-G",
      },
      vat("S", "24"),
    ),
  ],
  [
    "exempt line with VATEX-EU-AE is category AE",
    line(
      {
        taxCategory: "exempt",
        taxRate: "0",
        unit: "",
        exemptionReasonCode: "VATEX-EU-AE",
      },
      vat("AE", "0", { exemptionReasonCode: "VATEX-EU-AE" }),
    ),
  ],
  [
    "reverse charge product with a text keeps both",
    line(
      {
        taxCategory: "reverse_charge",
        taxRate: "0",
        unit: "",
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
        taxCategory: "exempt",
        taxRate: "0",
        unit: "",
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
    const exempt = { ...base, taxCategory: "exempt", taxRate: "0" };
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

  it("cuts the name, not the unit, when both are too long", () => {
    const [l] = toDocumentLines([
      { ...base, name: "a".repeat(255), unit: "box" },
    ]);
    expect(l.name).toBe(`${"a".repeat(249)} (box)`);
    expect(l.name).toHaveLength(255);
  });
});
