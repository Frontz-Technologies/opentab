import { describe, expect, it } from "vitest";
import {
  billFormSchema,
  createDocumentSchema,
  updateDocumentSchema,
  type BillFormValues,
} from "@/lib/entities";
import {
  billFormAmounts,
  statedTotalFits,
  toBillChanges,
  toBillInput,
} from "@/lib/invoicing/client";

const CONTACT = "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11";
const form = (over: Partial<BillFormValues> = {}): BillFormValues => ({
  contactId: CONTACT,
  supplierName: "",
  supplierTaxId: "",
  number: "INV-7",
  issueDate: "2026-12-14",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  categoryId: null,
  notes: "",
  internalNotes: "",
  paidOn: null,
  attemptId: "0b9e0c57-52c4-4a55-9a5a-0f2f4b6d1c22",
  lines: [
    {
      name: "Rent",
      quantity: "1",
      unitPrice: "100.00",
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
  ...over,
});

const VAT = {
  taxType: "vat",
  categoryCode: "S" as string | null,
  rate: "24.0000" as string | null,
  exemptionReasonCode: null,
  exemptionReasonText: null,
  baseAmount: "100.00",
  amount: "24.00",
};
const STORED = {
  name: "Goods",
  description: null,
  productId: null,
  unitCode: null,
  quantity: "1.0000",
  unitPrice: "100.000000",
  netAmount: "100.00",
};

describe("billFormSchema", () => {
  it("takes a filled form and needs a line and a date", () => {
    expect(billFormSchema.safeParse(form()).success).toBe(true);
    expect(billFormSchema.safeParse(form({ lines: [] })).success).toBe(false);
    expect(billFormSchema.safeParse(form({ issueDate: "" })).success).toBe(
      false,
    );
  });
});

describe("toBillInput", () => {
  it("is an input create_bill takes; empty fields are left out", () => {
    const input = toBillInput(form(), "EUR");
    expect(createDocumentSchema("bill").safeParse(input).success).toBe(true);
    expect(input).not.toHaveProperty("counterpartyName");
    expect(input).not.toHaveProperty("paidOn");
    expect(input).not.toHaveProperty("exchangeRate");
    expect(input).not.toHaveProperty("fileId");
    expect(input).toMatchObject({ contactId: CONTACT, number: "INV-7" });
  });

  it("carries the free supplier, the paid date, the file and a foreign rate", () => {
    const input = toBillInput(
      form({
        contactId: null,
        supplierName: "Acme",
        supplierTaxId: "099999999",
        paidOn: "2026-12-15",
        fileId: CONTACT,
        currencyCode: "USD",
        exchangeRate: "0.92",
      }),
      "EUR",
    );
    expect(createDocumentSchema("bill").safeParse(input).success).toBe(true);
    expect(input).toMatchObject({
      counterpartyName: "Acme",
      counterpartyTaxId: "099999999",
      paidOn: "2026-12-15",
      fileId: CONTACT,
      exchangeRate: "0.92",
    });
    expect(input).not.toHaveProperty("contactId");
  });
});

describe("a recorded bill in the form (D10)", () => {
  const [line] = form().lines;
  const recorded = (over: Partial<BillFormValues> = {}) =>
    form({
      amountsMode: "recorded",
      lines: [{ ...line, netAmount: "100.00", vatAmount: "23.99" }],
      ...over,
    });

  it("sends the stated amounts as they are, the VAT base with them", () => {
    const input = toBillInput(recorded(), "EUR");
    expect(createDocumentSchema("bill").safeParse(input).success).toBe(true);
    expect(input).toMatchObject({
      amountsMode: "recorded",
      lines: [
        {
          netAmount: "100.00",
          taxes: [{ baseAmount: "100.00", amount: "23.99" }],
        },
      ],
    });
  });

  it("sends no lines when no amount changed", () => {
    const opened = recorded();
    expect(
      toBillChanges({ ...opened, notes: "n" }, opened, "EUR"),
    ).not.toHaveProperty("lines");
  });

  it("needs the net of every line, and a printed total that the lines add up to", () => {
    expect(billFormSchema.safeParse(recorded({ lines: [line] })).success).toBe(
      false,
    );
    for (const [printed, fits] of [
      ["123.99", true],
      ["124.01", true],
      ["124.02", false],
    ] as const) {
      const parsed = billFormSchema.safeParse(
        recorded({ totalAsPrinted: printed }),
      );
      expect(statedTotalFits(recorded({ totalAsPrinted: printed }))).toBe(fits);
      expect(parsed.success).toBe(true);
    }
  });
});

describe("toBillChanges", () => {
  const changes = (over: Partial<BillFormValues>, opened = form()) =>
    toBillChanges(form({ ...opened, ...over }), opened, "EUR");

  it("is null when nothing changed", () => {
    expect(changes({})).toBeNull();
  });

  it("sends only what changed: no lines, no paid date (D10, D32)", () => {
    const paid = form({ paidOn: "2026-12-14" });
    expect(changes({ internalNotes: "seen" }, paid)).toEqual({
      internalNotes: "seen",
    });
  });

  it("sends lines when a line or the tax mode changed", () => {
    const [line] = form().lines;
    expect(changes({ lines: [{ ...line, unitPrice: "110.00" }] })).toEqual({
      lines: [expect.objectContaining({ unitPrice: "110.00" })],
    });
    expect(changes({ pricesIncludeTax: true })).toMatchObject({
      pricesIncludeTax: true,
      lines: [expect.anything()],
    });
  });

  it("clears the paid date, a text and the contact with null", () => {
    const opened = form({ paidOn: "2026-12-14", notes: "x" });
    const out = changes(
      { paidOn: null, notes: "", contactId: null, supplierName: "Acme" },
      opened,
    );
    expect(out).toEqual({
      paidOn: null,
      notes: null,
      contactId: null,
      counterpartyName: "Acme",
    });
    expect(
      updateDocumentSchema("bill").safeParse({ id: CONTACT, ...out }).success,
    ).toBe(true);
  });

  it("sends a foreign rate when the rate or the currency changed", () => {
    const usd = form({ currencyCode: "USD", exchangeRate: "0.92" });
    expect(changes({ exchangeRate: "0.95" }, usd)).toEqual({
      exchangeRate: "0.95",
    });
    expect(changes({ currencyCode: "EUR" }, usd)).toEqual({
      currencyCode: "EUR",
    });
  });
});

describe("the printed total (second review)", () => {
  const [line] = form().lines;

  it("allows 0.005 for each unit of quantity on top of 0.02", () => {
    const tenUnits = (totalAsPrinted: string) =>
      form({
        amountsMode: "recorded",
        lines: [
          { ...line, quantity: "10", netAmount: "100.00", vatAmount: "24.00" },
        ],
        totalAsPrinted,
      });
    expect(statedTotalFits(tenUnits("124.07"))).toBe(true);
    expect(statedTotalFits(tenUnits("124.08"))).toBe(false);
  });

  it("allows the rounding of the unit price as shown, 1.00 at most", () => {
    const lines = (quantity: string, unitPrice: string, printed: string) =>
      form({
        amountsMode: "recorded",
        lines: [
          {
            ...line,
            quantity,
            unitPrice,
            netAmount: "100.00",
            vatAmount: "24.00",
          },
        ],
        totalAsPrinted: printed,
      });
    // 3,500 kWh at four decimals: 0.175 on top of 0.02.
    expect(statedTotalFits(lines("3500", "0.1234", "124.19"))).toBe(true);
    expect(statedTotalFits(lines("3500", "0.1234", "124.20"))).toBe(false);
    expect(statedTotalFits(lines("1000", "0.10", "125.00"))).toBe(true);
    expect(statedTotalFits(lines("1000", "0.10", "125.01"))).toBe(false);
  });

  it("checks a corrected net with the withheld tax and the VAT base as stored", () => {
    const amounts = billFormAmounts(
      [
        {
          ...STORED,
          netAmount: "1000.00",
          taxes: [
            { ...VAT, baseAmount: "900.00", amount: "216.00" },
            {
              ...VAT,
              taxType: "withholding",
              categoryCode: null,
              rate: "20",
              baseAmount: "1000.00",
              amount: "200.00",
            },
          ],
        },
      ],
      "recorded",
    );
    const corrected = (totalAsPrinted: string) =>
      form({
        ...amounts,
        lines: [{ ...amounts.lines[0], netAmount: "990.00" }],
        totalAsPrinted,
      });
    // 990.00 + 216.00 VAT - 200.00 withheld.
    expect(statedTotalFits(corrected("1006.00"))).toBe(true);
    expect(statedTotalFits(corrected("1016.00"))).toBe(false);
    expect(toBillInput(corrected("1006.00"), "EUR").lines[0].taxes).toEqual([
      expect.objectContaining({ baseAmount: "900.00", amount: "216.00" }),
      expect.objectContaining({ baseAmount: "1000.00", amount: "200.00" }),
    ]);
  });
});

describe("a tax on the whole bill", () => {
  it("goes back as one row, however many lines it was split over", () => {
    const share = (amount: string) => ({
      ...VAT,
      taxType: "stamp_duty",
      categoryCode: null,
      rate: null,
      baseAmount: "0.00",
      amount,
    });
    const lines = ["0.34", "0.33", "0.33", "0.33", "0.33", "0.34"].map((a) => ({
      ...STORED,
      taxes: [share(a)],
    }));
    const amounts = billFormAmounts(lines as never, "computed");
    expect(amounts.documentTaxes).toEqual([
      expect.objectContaining({ taxType: "stamp_duty", amount: "2.00" }),
    ]);
    const sent = toBillInput(form(amounts), "EUR").lines;
    expect(sent.map((l) => l.taxes.length)).toEqual([1, 0, 0, 0, 0, 0]);
  });
});

describe("stored VAT rows go back as they were", () => {
  const sent = (
    taxes: (typeof VAT)[],
    mode: "computed" | "recorded",
    over: Partial<BillFormValues["lines"][number]> = {},
  ) => {
    const amounts = billFormAmounts([{ ...STORED, taxes }], mode);
    const lines = [{ ...amounts.lines[0], ...over }];
    return toBillInput(form({ ...amounts, lines }), "EUR").lines[0].taxes;
  };

  it.each(["G", "K", "O"])(
    "keeps category %s without an exemption code",
    (categoryCode) => {
      const row = {
        ...VAT,
        categoryCode,
        rate: categoryCode === "O" ? null : "0.0000",
        amount: "0.00",
      };
      for (const mode of ["computed", "recorded"] as const) {
        expect(sent([row as typeof VAT], mode)).toEqual([
          expect.objectContaining({ categoryCode, rate: row.rate }),
        ]);
        expect(sent([row as typeof VAT], mode, { name: "Renamed" })).toEqual([
          expect.objectContaining({ categoryCode }),
        ]);
      }
    },
  );

  it("adds no 0% row to a line without VAT", () => {
    expect(sent([], "computed")).toEqual([]);
    expect(sent([], "computed", { unitPrice: "5" })).toEqual([]);
  });

  it("takes the person's choice once the VAT of the line changes", () => {
    expect(
      sent([], "computed", { taxCategory: "standard", taxRate: "24" }),
    ).toEqual([{ taxType: "vat", categoryCode: "S", rate: "24" }]);
  });
});

describe("a recorded bill's amounts as the person corrected them", () => {
  const recorded = (over: Partial<BillFormValues["lines"][number]>) =>
    form({
      amountsMode: "recorded",
      lines: [
        {
          name: "Rent",
          quantity: "1",
          unitPrice: "100",
          taxCategory: "zero_rated",
          taxRate: "0",
          netAmount: "100.00",
          ...over,
        },
      ],
    });

  it.each([
    ["no VAT row", null],
    [
      "a 0% row",
      {
        categoryCode: "Z",
        rate: "0.0000",
        exemptionReasonCode: null,
        exemptionReasonText: null,
      },
    ],
  ])("refuses VAT of 24.00 at a rate of 0 (%s)", (_name, storedVat) => {
    const parsed = billFormSchema.safeParse(
      recorded({ vatAmount: "24.00", storedVat }),
    );
    expect(parsed.error?.issues[0]).toMatchObject({
      path: ["lines", 0, "taxRate"],
    });
    expect(
      billFormSchema.safeParse(recorded({ vatAmount: "0", storedVat })).success,
    ).toBe(true);
  });

  it("sends the rate again with the lines when only the date moved", () => {
    const opened = {
      ...recorded({ vatAmount: "0" }),
      currencyCode: "USD",
      exchangeRate: "0.90",
    };
    expect(
      toBillChanges({ ...opened, issueDate: "2026-12-20" }, opened, "EUR"),
    ).toMatchObject({ issueDate: "2026-12-20", exchangeRate: "0.90" });
  });

  it("sends the lines again with another currency", () => {
    const opened = recorded({ vatAmount: "0" });
    const changes = toBillChanges(
      { ...opened, currencyCode: "USD", exchangeRate: "0.90" },
      opened,
      "EUR",
    );
    expect(changes).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.90",
      lines: [{ netAmount: "100.00" }],
    });
  });
});
