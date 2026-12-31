import { describe, expect, it } from "vitest";
import {
  creditFormStart,
  toCreditInput,
  type CreditSource,
} from "@/lib/invoicing/client";
import type { CreditFormValues, SaleFormLine } from "@/lib/entities";
import { creditFormSchema, VAT_EXEMPTIONS } from "@/lib/entities";
import { UNIT_CODES } from "@/lib/books";

const base = {
  invoiceId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
  issueDate: "2026-12-01",
  reason: "return",
  attemptId: "7b0e2f64-1c1a-4f0e-8a55-2f0d6c1a9b33",
  lines: [
    {
      name: "Work",
      quantity: "2",
      unitPrice: "50.00",
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
} satisfies CreditFormValues;

const source = {
  contactId: "9a2d4e71-5b8c-4f6a-3d0e-1c9b7f5a3e22",
  currencyCode: "USD",
  exchangeRate: "0.92000000",
  pricesIncludeTax: false,
  invoiceId: "2c8e6a13-4d7b-4e9f-8a21-6b3c0d5e7f44",
} satisfies CreditSource;

describe("toCreditInput", () => {
  it("keeps the source rate and links the whole invoice amount", () => {
    const result = toCreditInput(base, source, "EUR");
    expect(result.exchangeRate).toBe("0.92000000");
    expect(result.currencyCode).toBe("USD");
    expect(result.credits).toEqual([{ documentId: source.invoiceId }]);
    expect(result.credits?.[0]).not.toHaveProperty("amount");
  });

  it("omits exchangeRate for the base currency", () => {
    const result = toCreditInput(
      base,
      { ...source, currencyCode: "EUR" },
      "EUR",
    );
    expect("exchangeRate" in result).toBe(false);
  });

  it("keeps pricesIncludeTax from the source", () => {
    const result = toCreditInput(
      base,
      { ...source, pricesIncludeTax: true },
      "EUR",
    );
    expect(result.pricesIncludeTax).toBe(true);
  });

  it("omits credits when the source has no invoice", () => {
    const unlinked = { ...source, invoiceId: undefined };
    const result = toCreditInput(base, unlinked, "EUR");
    expect("credits" in result).toBe(false);
  });

  it("maps blank or missing reasonNote and notes to null", () => {
    const result = toCreditInput(
      { ...base, reasonNote: "   ", notes: "  " },
      source,
      "EUR",
    );
    expect(result.reasonNote).toBeNull();
    expect(result.notes).toBeNull();
  });

  it("does not copy the form invoiceId", () => {
    const result = toCreditInput(
      base,
      { ...source, invoiceId: undefined },
      "EUR",
    );
    expect(result).not.toHaveProperty("invoiceId");
  });
});

describe("creditFormSchema", () => {
  it("refuses an unknown reason", () => {
    expect(
      creditFormSchema.safeParse({ ...base, reason: "gift" }).success,
    ).toBe(false);
  });

  it("refuses an extra key such as currencyCode", () => {
    expect(
      creditFormSchema.safeParse({ ...base, currencyCode: "USD" }).success,
    ).toBe(false);
  });
});

describe("creditFormStart", () => {
  const line = (
    id: string,
    vat: {
      categoryCode: string;
      rate?: string | null;
      exemptionReasonCode?: string | null;
      exemptionReasonText?: string | null;
    } | null,
    over: {
      unitCode?: string | null;
      quantity?: string;
      unitPrice?: string;
    } = {},
  ) => ({
    id,
    name: "Work",
    description: null,
    productId: null,
    unitCode: over.unitCode ?? null,
    quantity: over.quantity ?? "1",
    unitPrice: over.unitPrice ?? "10",
    taxes: vat
      ? [
          {
            taxType: "vat",
            categoryCode: vat.categoryCode,
            rate: vat.rate ?? null,
            exemptionReasonCode: vat.exemptionReasonCode ?? null,
            exemptionReasonText: vat.exemptionReasonText ?? null,
          },
        ]
      : [],
  });

  it("maps the 0% categories to reason choices", () => {
    const invoice = {
      lines: [
        line("ae", {
          categoryCode: "AE",
          rate: "0",
          exemptionReasonCode: "VATEX-EU-AE",
          exemptionReasonText: "Reverse charge",
        }),
        line("g", {
          categoryCode: "G",
          rate: "0",
          exemptionReasonCode: "VATEX-EU-G",
        }),
        line("o", {
          categoryCode: "O",
          rate: null,
          exemptionReasonCode: "VATEX-EU-O",
        }),
        line("z", { categoryCode: "Z", rate: "0" }),
        line("e-own", {
          categoryCode: "E",
          rate: "0",
          exemptionReasonText: "Άρθρο 22",
        }),
        line("e-small", {
          categoryCode: "E",
          rate: "0",
          exemptionReasonText: "Ο toll γράφει εδώ",
        }),
      ],
    };
    const start = creditFormStart(invoice);
    expect(start.exemptions["ae"]).toEqual({
      reason: "reverseCharge",
      text: "Reverse charge",
    });
    expect(start.exemptions["g"].reason).toBe("exportGoods");
    expect(start.exemptions["o"].reason).toBe("outsideScope");
    expect(start.exemptions["z"]).toBeUndefined();
    expect(start.exemptions["e-own"]).toEqual({
      reason: "own",
      text: "Άρθρο 22",
    });
    expect(start.exemptions["e-small"]).toEqual({
      reason: "own",
      text: "Ο toll γράφει εδώ",
    });
  });

  it("copies a stored unit code with its word", () => {
    const start = creditFormStart({
      lines: [
        line("mon", { categoryCode: "S", rate: "24" }, { unitCode: "MON" }),
      ],
    });
    expect(start.items[0].unit).toBe("month");
    expect(start.units["mon"]).toEqual({ word: "month", code: "MON" });
  });

  it("drops trailing zeros and reads a line without a VAT row as standard", () => {
    const start = creditFormStart({
      lines: [
        line(
          "n",
          { categoryCode: "S", rate: "24" },
          { quantity: "2.0000", unitPrice: "100.000000" },
        ),
        line("no-vat", null),
      ],
    });
    expect(start.items[0].quantity).toBe("2");
    expect(start.items[0].unitPrice).toBe("100");
    expect(start.items[1].taxCategory).toBe("standard");
    expect(start.items[1].taxRate).toBe("");
  });

  it("round-trips every form line back to the invoice line", () => {
    const invoice = {
      lines: [
        line("ae", {
          categoryCode: "AE",
          rate: "0",
          exemptionReasonCode: "VATEX-EU-AE",
          exemptionReasonText: "Reverse charge",
        }),
        line("g", {
          categoryCode: "G",
          rate: "0",
          exemptionReasonCode: "VATEX-EU-G",
        }),
        line("o", {
          categoryCode: "O",
          rate: null,
          exemptionReasonCode: "VATEX-EU-O",
        }),
        line("z", { categoryCode: "Z", rate: "0" }),
        line("e-own", {
          categoryCode: "E",
          rate: "0",
          exemptionReasonText: "Άρθρο 22",
        }),
        line("e-small", {
          categoryCode: "E",
          rate: "0",
          exemptionReasonText: "Ο toll γράφει εδώ",
        }),
        line("s", { categoryCode: "S", rate: "24.0000" }, { unitCode: "MON" }),
        ...UNIT_CODES.map((code, i) =>
          line(`u-${i}`, { categoryCode: "S", rate: "24" }, { unitCode: code }),
        ),
      ],
    };
    const start = creditFormStart(invoice);
    const formLines: SaleFormLine[] = start.items.map((item) => {
      const exemption = start.exemptions[item.id];
      const reason = exemption?.reason;
      return {
        productId: item.productId || null,
        name: item.name,
        description: item.description || null,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        unit: item.unit || null,
        unitCode: start.units[item.id]?.code ?? null,
        taxCategory: item.taxCategory as SaleFormLine["taxCategory"],
        taxRate: item.taxRate,
        exemptionReasonCode:
          (reason && VAT_EXEMPTIONS.find((e) => e.id === reason)?.code) || null,
        exemptionReasonText: exemption?.text || null,
      };
    });
    const result = toCreditInput(
      {
        invoiceId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
        issueDate: "2026-12-01",
        reason: "return",
        attemptId: "7b0e2f64-1c1a-4f0e-8a55-2f0d6c1a9b33",
        lines: formLines,
      },
      { ...source, currencyCode: "EUR", invoiceId: undefined },
      "EUR",
    );
    invoice.lines.forEach((original, i) => {
      const got = result.lines[i].taxes[0];
      expect(result.lines[i].unitCode).toBe(original.unitCode);
      expect(got.categoryCode).toBe(original.taxes[0].categoryCode);
      expect(got.exemptionReasonCode ?? null).toBe(
        original.taxes[0].exemptionReasonCode ?? null,
      );
      expect(got.exemptionReasonText ?? null).toBe(
        original.taxes[0].exemptionReasonText ?? null,
      );
      const expectedRate = original.taxes[0].rate;
      const gotRate = got.rate ?? null;
      expect(gotRate === null).toBe(expectedRate === null);
      if (expectedRate !== null && gotRate !== null) {
        expect(Number(gotRate)).toBe(Number(expectedRate));
      }
    });
  });
});

describe("credit line exemption", () => {
  it("maps a zero-rate standard line with an exemption code to category G", () => {
    const result = toCreditInput(
      {
        ...base,
        lines: [
          {
            ...base.lines[0],
            taxRate: "0",
            taxCategory: "standard",
            exemptionReasonCode: "VATEX-EU-G",
          },
        ],
      },
      source,
      "EUR",
    );
    expect(result.lines[0].taxes[0].categoryCode).toBe("G");
  });
});
