import { describe, it, expect } from "vitest";
import { interpretPurchase } from "../lib/country/providers/gr/integrations/mydata/inbound/interpret";
import type { ParsedInvoice } from "../lib/country/providers/gr/integrations/mydata/inbound/types";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

type Line = ParsedInvoice["invoiceDetails"][number];
type Classification = Line["expensesClassification"][number];

const EXP: Classification = {
  classificationType: "E3_102_001",
  classificationCategory: "category2_1",
};
const CALC: Classification = {
  classificationType: "VAT_361",
  classificationCategory: "category2_95",
};
const NOCAT: Classification = { classificationType: "VAT_361" };

const MARK = "400000000000001";

function withClass(
  inv: ParsedInvoice,
  lineIndex: number,
  entries: Classification[],
): ParsedInvoice {
  const copy = structuredClone(inv);
  copy.invoiceDetails[lineIndex]!.expensesClassification = entries;
  return copy;
}

const BASE: InvoiceSpec["lines"] = [
  { net: "100.00", vat: "0.00", cat: "7" },
  { net: "100.00", vat: "24.00", cat: "1" },
];

/** An expense line, then a line that repeats its base with VAT 24 (category2_95). */
function reverse(type: string, spec: InvoiceSpec = {}): ParsedInvoice {
  return withClass(
    withClass(invoice(MARK, { type, lines: BASE, ...spec }), 0, [EXP]),
    1,
    [CALC],
  );
}

describe("interpretPurchase: reverse charge", () => {
  it.each(["14.1", "14.2", "14.3", "14.4", "14.31"])(
    "reads a reconciled %s as cost 100 with 24 self-assessed",
    (type) => {
      const r = interpretPurchase(reverse(type));
      expect(r.comparableAmount).toBe("100.00");
      expect(r.sourceGross).toBe("224.00");
      expect(r.selfAssessedVat).toBe("24.00");
      expect(r.treatment).toBe("to_cost");
      expect(r.reviewReason).toBeNull();
      expect(r.expenseLines).toHaveLength(1);
      expect(r.expenseLines[0]!.netValue).toBe("100.00");
    },
  );

  it("moves a zero-VAT record to cost", () => {
    const r = interpretPurchase(
      invoice(MARK, {
        type: "14.1",
        lines: [{ net: "100.00", vat: "0.00", cat: "7" }],
      }),
    );
    expect(r).toMatchObject({
      treatment: "to_cost",
      comparableAmount: "100.00",
      selfAssessedVat: null,
      reviewReason: null,
    });
    expect(r.expenseLines).toHaveLength(1);
  });

  it("keeps a record in USD in its own currency amounts", () => {
    const r = interpretPurchase(reverse("14.1", { currency: "USD" }));
    expect(r.comparableAmount).toBe("100.00");
    expect(r.selfAssessedVat).toBe("24.00");
  });

  it("sums calculation lines at different rates", () => {
    const inv = invoice(MARK, {
      type: "14.1",
      lines: [
        { net: "100.00", vat: "0.00", cat: "7" },
        { net: "100.00", vat: "0.00", cat: "7" },
        { net: "120.00", vat: "28.80", cat: "1" },
        { net: "80.00", vat: "12.80", cat: "2" },
      ],
    });
    const r = interpretPurchase(
      withClass(withClass(inv, 2, [CALC]), 3, [CALC]),
    );
    expect(r.selfAssessedVat).toBe("41.60");
    expect(r.comparableAmount).toBe("200.00");
    expect(r.treatment).toBe("to_cost");
  });

  it("ignores a classification without a category", () => {
    const r = interpretPurchase(withClass(reverse("14.1"), 1, [NOCAT, CALC]));
    expect(r).toMatchObject({
      treatment: "to_cost",
      reviewReason: null,
      comparableAmount: "100.00",
      selfAssessedVat: "24.00",
    });
  });
});

describe("interpretPurchase: the five review reasons", () => {
  it("supplier_vat_charged: VAT and no calculation line", () => {
    const r = interpretPurchase(
      invoice(MARK, {
        type: "14.2",
        lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
      }),
    );
    expect(r).toMatchObject({
      reviewReason: "supplier_vat_charged",
      treatment: "review",
      comparableAmount: "124.00",
      selfAssessedVat: null,
    });
  });

  it("supplier_vat_charged: a line with mixed categories is not a calculation", () => {
    const r = interpretPurchase(withClass(reverse("14.1"), 1, [CALC, EXP]));
    expect(r.reviewReason).toBe("supplier_vat_charged");
  });

  it("base_differs: the calculation base is not the cost base", () => {
    const r = interpretPurchase(
      reverse("14.1", {
        lines: [
          { net: "100.00", vat: "0.00", cat: "7" },
          { net: "90.00", vat: "21.60", cat: "1" },
        ],
      }),
    );
    expect(r.reviewReason).toBe("base_differs");
  });

  it("base_differs: a reconciled record plus an extra VAT line", () => {
    const r = interpretPurchase(
      reverse("14.1", {
        lines: [...BASE, { net: "50.00", vat: "12.00", cat: "1" }],
      }),
    );
    expect(r.reviewReason).toBe("base_differs");
  });

  it("totals_differ: the summary net is not the lines' net", () => {
    expect(
      interpretPurchase(reverse("14.1", { net: "50.00" })).reviewReason,
    ).toBe("totals_differ");
  });

  it("totals_differ: VAT only in the summary", () => {
    const r = interpretPurchase(
      invoice(MARK, {
        type: "14.1",
        vat: "10.00",
        lines: [{ net: "100.00", vat: "0.00", cat: "7" }],
      }),
    );
    expect(r.reviewReason).toBe("totals_differ");
  });

  it("gross_differs: the gross is not net plus VAT", () => {
    expect(
      interpretPurchase(reverse("14.1", { gross: "230.00" })).reviewReason,
    ).toBe("gross_differs");
  });

  it("extra_charges: fees on the summary", () => {
    const r = interpretPurchase(
      reverse("14.1", { summary: { totalFeesAmount: "5.00" } }),
    );
    expect(r.reviewReason).toBe("extra_charges");
  });

  it("extra_charges: fees in the document's taxesTotals", () => {
    const inv = reverse("14.1");
    inv.taxesTotals = [{ taxType: "1", taxAmount: "5.00" }];
    const r = interpretPurchase(inv);
    expect(r.reviewReason).toBe("extra_charges");
    expect(r.treatment).toBe("review");
  });
});

describe("interpretPurchase: other purchase rules", () => {
  it("books a 13.1 from a Greek issuer", () => {
    const r = interpretPurchase(invoice(MARK, { type: "13.1" }));
    expect(r).toMatchObject({
      treatment: "book",
      comparableAmount: "124.00",
      selfAssessedVat: null,
      reviewReason: null,
    });
  });

  it("moves a 13.1 from a foreign issuer to cost", () => {
    const r = interpretPurchase(
      invoice(MARK, { type: "13.1", issuerCountry: "DE" }),
    );
    expect(r.treatment).toBe("to_cost");
  });

  it("books a 16.1 as received", () => {
    expect(interpretPurchase(invoice(MARK, { type: "16.1" })).treatment).toBe(
      "book",
    );
  });

  it("adds withholding back to the comparable amount", () => {
    const r = interpretPurchase(
      invoice(MARK, {
        type: "13.1",
        summary: { totalWithheldAmount: "10.00", totalGrossValue: "114.00" },
      }),
    );
    expect(r.comparableAmount).toBe("124.00");
    expect(r.sourceGross).toBe("114.00");
  });

  it("throws on an amount that is not a plain decimal", () => {
    const bad = reverse("14.1");
    (bad.invoiceDetails[1] as { vatAmount: string }).vatAmount = "abc";
    expect(() => interpretPurchase(bad)).toThrow();
  });
});

describe("interpretPurchase: a line classified only category2_95 is never cost", () => {
  const withCalcLine = (net: string, vat: string) =>
    withClass(
      withClass(
        invoice(MARK, {
          type: "14.1",
          lines: [
            { net: "100.00", vat: "0.00", cat: "7" },
            { net, vat, cat: "7" },
          ],
        }),
        0,
        [EXP],
      ),
      1,
      [CALC],
    );

  it.each([
    ["VAT 0, same base", "100.00", "0.00", null, "100.00", null],
    ["VAT 24, same base", "100.00", "24.00", null, "100.00", "24.00"],
    ["VAT 0, other base", "50.00", "0.00", "base_differs", "200.00", null],
    ["VAT 12, other base", "50.00", "12.00", "base_differs", "200.00", null],
  ])("%s", (_name, net, vat, reason, amount, selfAssessed) => {
    const r = interpretPurchase(withCalcLine(net, vat));
    expect(r.reviewReason).toBe(reason);
    expect(r.selfAssessedVat).toBe(selfAssessed);
    if (reason === null) {
      expect(r.comparableAmount).toBe(amount);
      expect(r.expenseLines).toHaveLength(1);
    } else {
      expect(r.treatment).toBe("review");
    }
  });
});
