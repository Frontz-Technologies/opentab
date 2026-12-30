import { describe, expect, it } from "vitest";
import { saleAmounts } from "@/lib/import/sales/amounts";
import { groupSaleRows, type SaleGroup } from "@/lib/import/sales/group";
import {
  blankCell,
  saleDocument,
  saleImportKey,
  unreadableField,
} from "@/lib/import/sales/input";

const ORG = "org-1";

function rowsOf(
  data: Record<string, unknown>[],
  field: "invoiceNumber" | "creditNoteNumber" = "invoiceNumber",
): SaleGroup[] {
  return groupSaleRows(
    data.map((data, index) => ({ rowNumber: index + 2, data })),
    field,
  );
}

const HEAD = {
  contactName: "ACME Ltd",
  contactVatNumber: "EL123456789",
  issueDate: "2026-03-01",
  currencyCode: "EUR",
};

function amountsFor(group: SaleGroup, total: string) {
  const result = saleAmounts(
    group.lines.map((line) => ({
      quantity: String(line.quantity),
      unitPrice: String(line.unitPrice),
      taxRate: String(line.taxRate),
    })),
    total,
    "EUR",
    false,
  );
  if (!result.ok) throw new Error("does not fit");
  return result.lines;
}

function document(
  group: SaleGroup,
  kind: "invoice" | "credit_note" = "invoice",
) {
  const total = String(group.header.total);
  return saleDocument({
    orgId: ORG,
    kind,
    group,
    amounts: amountsFor(group, total),
    contactId: "contact-1",
    exchangeRate: "1",
    pricesIncludeTax: false,
    key: "the-key",
  });
}

function recordedLines(doc: ReturnType<typeof document>) {
  if (doc.content.mode !== "recorded") throw new Error("not recorded");
  return doc.content.lines;
}

describe("saleDocument, a numbered group", () => {
  const group = rowsOf([
    {
      ...HEAD,
      invoiceNumber: "INV-1",
      total: "135.30",
      itemName: "Work",
      quantity: "2",
      unitPrice: "50.00",
      taxRate: "24",
    },
    {
      ...HEAD,
      invoiceNumber: "INV-1",
      total: "135.30",
      itemName: "Extra",
      quantity: "1",
      unitPrice: "10.00",
      taxRate: "13",
    },
  ])[0];

  it("records an issued external document with the file's amounts", () => {
    const doc = document(group);
    expect(doc.issuer).toBe("external");
    expect(doc.status).toBe("issued");
    expect(doc.number).toBe("INV-1");
    expect(doc.origin).toBe("import");
    expect(doc.issueDate).toBe("2026-03-01");
    expect(doc.currencyCode).toBe("EUR");
    expect(doc.exchangeRate).toBe("1");
    expect(doc.importIdempotencyKey).toBe("the-key");
    const content = doc.content;
    expect(content.mode).toBe("recorded");
    const lines = recordedLines(doc);
    expect(lines.map((l) => l.netAmount)).toEqual(["100.00", "10.00"]);
    expect(lines.map((l) => l.taxes[0].amount)).toEqual(["24.00", "1.30"]);
    expect(lines.map((l) => l.taxes[0].categoryCode)).toEqual(["S", "S"]);
    expect(lines.map((l) => l.name)).toEqual(["Work", "Extra"]);
    expect(doc.issuedAt?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(doc.counterpartyName).toBe("ACME Ltd");
    expect(doc.counterpartyTaxId).toBe("EL123456789");
    expect("reason" in doc).toBe(false);
  });

  it("marks a 0% line as category Z", () => {
    const zero = rowsOf([
      {
        ...HEAD,
        invoiceNumber: "INV-2",
        total: "10.00",
        itemName: "Free",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0",
      },
    ])[0];
    const doc = document(zero);
    const content = doc.content;
    expect(content.mode).toBe("recorded");
    expect(content.lines[0].taxes[0].categoryCode).toBe("Z");
  });
});

describe("saleDocument, a credit note", () => {
  it("carries reason and reasonNote", () => {
    const group = rowsOf(
      [
        {
          ...HEAD,
          creditNoteNumber: "CN-1",
          total: "12.40",
          itemName: "Work",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "24",
          reason: "Return",
          reasonNote: "damaged goods",
        },
      ],
      "creditNoteNumber",
    )[0];
    const doc = document(group, "credit_note");
    expect(doc.kind).toBe("credit_note");
    expect(doc.reason).toBe("Return");
    expect(doc.reasonNote).toBe("damaged goods");
  });
});

describe("saleDocument, a row without a number", () => {
  it("becomes a draft OpenTab issues, with computed amounts", () => {
    const group = rowsOf([
      {
        ...HEAD,
        total: "12.40",
        itemName: "Work",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "24",
      },
    ])[0];
    const doc = document(group);
    expect(doc.issuer).toBe("opentab");
    expect(doc.number).toBeUndefined();
    expect(doc.status).toBeUndefined();
    expect(doc.issuedAt).toBeUndefined();
    expect("counterpartyName" in doc).toBe(false);
    expect("counterpartyTaxId" in doc).toBe(false);
    const content = doc.content;
    expect(content.mode).toBe("computed");
    expect("netAmount" in content.lines[0]).toBe(false);
    expect(content.lines[0].taxes[0]).toMatchObject({
      taxType: "vat",
      categoryCode: "S",
      rate: "24",
    });
    expect("reason" in doc).toBe(false);
  });
});

describe("saleDocument, units", () => {
  function withUnit(unit: string | undefined) {
    const row: Record<string, unknown> = {
      ...HEAD,
      invoiceNumber: "INV-3",
      total: "12.40",
      itemName: "Work",
      quantity: "1",
      unitPrice: "10.00",
      taxRate: "24",
    };
    if (unit !== undefined) row.unit = unit;
    const doc = document(rowsOf([row])[0]);
    return doc.content.lines[0];
  }

  it("maps a known word to its code", () => {
    expect(withUnit("hour")).toMatchObject({
      unitCode: "HUR",
      description: null,
    });
    expect(withUnit(" Hour ")).toMatchObject({
      unitCode: "HUR",
      description: null,
    });
  });

  it("keeps an unknown word as the description", () => {
    expect(withUnit("pcs")).toMatchObject({
      unitCode: null,
      description: "pcs",
    });
  });

  it("gives null for no unit", () => {
    expect(withUnit(undefined)).toMatchObject({
      unitCode: null,
      description: null,
    });
  });
});

describe("saleImportKey", () => {
  function unnumbered(overrides: Record<string, unknown> = {}): SaleGroup {
    return rowsOf([
      {
        contactName: "ACME",
        issueDate: "2026-03-01",
        total: "12.40",
        itemName: "A",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "24",
        ...overrides,
      },
    ])[0];
  }

  const key = (group: SaleGroup, nth = 0) =>
    saleImportKey(ORG, "invoice", group, nth);

  it("ignores the case and spelling of a number", () => {
    const a = rowsOf([{ invoiceNumber: "inv-1" }])[0];
    const b = rowsOf([{ invoiceNumber: "INV-1" }])[0];
    expect(key(a)).toBe(key(b));
  });

  it("puts the kind in the key", () => {
    const invoice = rowsOf([{ invoiceNumber: "57" }])[0];
    const credit = rowsOf([{ creditNoteNumber: "57" }], "creditNoteNumber")[0];
    expect(saleImportKey(ORG, "invoice", invoice, 0)).not.toBe(
      saleImportKey(ORG, "credit_note", credit, 0),
    );
  });

  it("tells apart unnumbered rows by their line", () => {
    expect(key(unnumbered({ itemName: "A" }))).not.toBe(
      key(unnumbered({ itemName: "B" })),
    );
  });

  it("uses nth to tell apart fully equal rows", () => {
    const first = unnumbered();
    const second = unnumbered();
    expect(key(first, 0)).toBe(key(second, 0));
    expect(key(first, 0)).not.toBe(key(first, 1));
  });

  it("compares totals numerically", () => {
    expect(key(unnumbered({ total: "50.00" }))).toBe(
      key(unnumbered({ total: "50" })),
    );
  });

  it("counts a contact name as written", () => {
    expect(key(unnumbered({ contactName: "ACME Ltd" }))).not.toBe(
      key(unnumbered({ contactName: "Acme Ltd" })),
    );
    expect(key(unnumbered({ contactName: "ACME Ltd " }))).toBe(
      key(unnumbered({ contactName: "ACME Ltd" })),
    );
  });
});

describe("saleImportKey, every part of an unnumbered row's key", () => {
  function base(overrides: Record<string, unknown> = {}): SaleGroup {
    return rowsOf([
      {
        contactName: "ACME",
        contactVatNumber: "EL123456789",
        issueDate: "2026-03-01",
        currencyCode: "EUR",
        total: "12.40",
        itemName: "A",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "24",
        ...overrides,
      },
    ])[0];
  }

  const baseGroup = base();
  const key = (group: SaleGroup, nth = 0) =>
    saleImportKey(ORG, "invoice", group, nth);

  const changes: [string, () => string][] = [
    ["orgId", () => saleImportKey("org-2", "invoice", baseGroup, 0)],
    ["kind", () => saleImportKey(ORG, "credit_note", baseGroup, 0)],
    ["contactName", () => key(base({ contactName: "Other Co" }))],
    ["contactVatNumber", () => key(base({ contactVatNumber: "EL987654321" }))],
    [
      "contactVatNumber 'ask client'",
      () => key(base({ contactVatNumber: "ask client" })),
    ],
    ["issueDate", () => key(base({ issueDate: "2026-03-02" }))],
    ["dueDate", () => key(base({ dueDate: "2026-04-15" }))],
    ["currencyCode", () => key(base({ currencyCode: "USD" }))],
    ["total", () => key(base({ total: "13.00" }))],
    ["itemName", () => key(base({ itemName: "B" }))],
    ["unit", () => key(base({ unit: "hour" }))],
    ["quantity", () => key(base({ quantity: "2" }))],
    ["unitPrice", () => key(base({ unitPrice: "11.00" }))],
    ["taxRate", () => key(base({ taxRate: "13" }))],
    ["parentInvoiceNumber", () => key(base({ parentInvoiceNumber: "PI-1" }))],
    ["reason", () => key(base({ reason: "Return" }))],
    ["reasonNote", () => key(base({ reasonNote: "damaged" }))],
    ["nth", () => key(baseGroup, 1)],
  ];

  it.each(changes)("a different %s gives a different key", (_part, other) => {
    expect(key(baseGroup)).not.toBe(other());
  });

  it("tells an unreadable tax ID from no tax ID", () => {
    expect(key(base({ contactVatNumber: "ask client" }))).not.toBe(
      key(base({ contactVatNumber: "" })),
    );
  });

  it("gives the same key to the same text read differently", () => {
    expect(key(base({ itemName: "Caf\u00e9" }))).toBe(
      key(base({ itemName: "Cafe\u0301" })),
    );
    expect(key(base({ itemName: "A" }))).toBe(
      key(base({ itemName: "A\u00a0" })),
    );
    expect(key(base({ unit: "hour" }))).toBe(key(base({ unit: "Hour" })));
  });

  it("compares quantity, unitPrice, taxRate and total as numbers", () => {
    expect(key(base({ quantity: "1.00" }))).toBe(key(base({ quantity: "1" })));
    expect(key(base({ unitPrice: "10.00" }))).toBe(
      key(base({ unitPrice: "10" })),
    );
    expect(key(base({ taxRate: "24.00" }))).toBe(key(base({ taxRate: "24" })));
    expect(key(base({ total: "50.00" }))).toBe(key(base({ total: "50" })));
  });

  it("reads the tax ID canonically: the EL prefix and the bare number are one", () => {
    expect(key(base({ contactVatNumber: "123456789" }))).toBe(key(base()));
  });

  it("treats a filler tax ID as no tax ID", () => {
    expect(key(base({ contactVatNumber: "000000000" }))).toBe(
      key(base({ contactVatNumber: "" })),
    );
  });

  it("gives another key to another number", () => {
    expect(key(rowsOf([{ invoiceNumber: "57" }])[0])).not.toBe(
      key(rowsOf([{ invoiceNumber: "58" }])[0]),
    );
  });

  // As a run does: nth counts how many earlier groups share the base key.
  function keysOf(rows: Record<string, unknown>[]): string[] {
    const groups = rowsOf(rows);
    const seen = new Map<string, number>();
    return groups.map((group) => {
      const k = saleImportKey(ORG, "invoice", group, 0);
      const nth = seen.get(k) ?? 0;
      seen.set(k, nth + 1);
      return saleImportKey(ORG, "invoice", group, nth);
    });
  }

  const row = (overrides: Record<string, unknown> = {}) => ({
    contactName: "ACME",
    issueDate: "2026-03-01",
    currencyCode: "EUR",
    total: "12.40",
    itemName: "A",
    quantity: "1",
    unitPrice: "10.00",
    taxRate: "24",
    ...overrides,
  });

  it("gives a corrected dueDate a key of its own", () => {
    const first = keysOf([
      row({ dueDate: "2026-04-01" }),
      row({ dueDate: "2026-02-01" }),
    ]);
    const corrected = keysOf([row({ dueDate: "2026-05-01" })]);
    expect(corrected[0]).not.toBe(first[0]);
    expect(corrected[0]).not.toBe(first[1]);
  });

  it("keeps the key of an equal row when the other's tax ID is corrected", () => {
    const first = keysOf([row({ contactVatNumber: "ask client" }), row()]);
    const corrected = keysOf([row({ contactVatNumber: "EL123456789" }), row()]);
    expect(corrected[0]).not.toBe(first[0]);
    expect(corrected[1]).toBe(first[1]);
  });

  it("keeps the key of a row when the other's contact name is corrected", () => {
    const first = keysOf([
      row({ contactName: "acme" }),
      row({ contactName: "ACME" }),
    ]);
    const corrected = keysOf([
      row({ contactName: "acme", contactVatNumber: "EL123456789" }),
      row({ contactName: "ACME" }),
    ]);
    expect(corrected[1]).toBe(first[1]);
  });
});

describe("saleDocument, the whole result", () => {
  it("records a numbered invoice of two lines exactly", () => {
    const header = {
      contactName: "ACME Ltd",
      contactVatNumber: "EL123456789",
      issueDate: "2026-03-01",
      dueDate: "2026-03-15",
      currencyCode: "USD",
      invoiceNumber: "INV-10",
      total: "485.00",
    };
    const group = rowsOf([
      {
        ...header,
        itemName: "Consulting",
        quantity: "3",
        unitPrice: "100.00",
        taxRate: "24",
        unit: "hour",
      },
      {
        ...header,
        itemName: "Support",
        quantity: "2",
        unitPrice: "50.00",
        taxRate: "13",
        unit: "pcs",
      },
    ])[0];
    const doc = saleDocument({
      orgId: ORG,
      kind: "invoice",
      group,
      amounts: [
        { netAmount: "300.00", categoryCode: "S", taxAmount: "72.00" },
        { netAmount: "100.00", categoryCode: "S", taxAmount: "13.00" },
      ],
      contactId: "contact-42",
      exchangeRate: "0.920000",
      pricesIncludeTax: true,
      key: "key-1",
    });
    expect(doc).toEqual({
      orgId: ORG,
      kind: "invoice",
      origin: "import",
      contactId: "contact-42",
      issueDate: "2026-03-01",
      dueDate: "2026-03-15",
      currencyCode: "USD",
      exchangeRate: "0.920000",
      pricesIncludeTax: true,
      importIdempotencyKey: "key-1",
      issuer: "external",
      status: "issued",
      number: "INV-10",
      issuedAt: new Date("2026-03-01T00:00:00Z"),
      counterpartyName: "ACME Ltd",
      counterpartyTaxId: "EL123456789",
      content: {
        mode: "recorded",
        lines: [
          {
            name: "Consulting",
            quantity: "3",
            unitPrice: "100.00",
            unitCode: "HUR",
            description: null,
            netAmount: "300.00",
            taxes: [
              {
                taxType: "vat",
                categoryCode: "S",
                rate: "24",
                baseAmount: "300.00",
                amount: "72.00",
              },
            ],
          },
          {
            name: "Support",
            quantity: "2",
            unitPrice: "50.00",
            unitCode: null,
            description: "pcs",
            netAmount: "100.00",
            taxes: [
              {
                taxType: "vat",
                categoryCode: "S",
                rate: "13",
                baseAmount: "100.00",
                amount: "13.00",
              },
            ],
          },
        ],
      },
    });
  });

  it("does not store a filler tax ID", () => {
    const group = rowsOf([
      {
        ...HEAD,
        contactVatNumber: "000000000",
        invoiceNumber: "INV-11",
        total: "12.40",
        itemName: "Work",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "24",
      },
    ])[0];
    const doc = saleDocument({
      orgId: ORG,
      kind: "invoice",
      group,
      amounts: [{ netAmount: "10.00", categoryCode: "S", taxAmount: "2.40" }],
      contactId: "contact-1",
      exchangeRate: "1",
      pricesIncludeTax: false,
      key: "key-4",
    });
    expect(doc.counterpartyTaxId).toBeNull();
  });

  it("records a numbered credit note with reason and reasonNote exactly", () => {
    const group = rowsOf(
      [
        {
          contactName: "ACME Ltd",
          issueDate: "2026-04-02",
          currencyCode: "EUR",
          creditNoteNumber: "CN-10",
          total: "12.40",
          itemName: "Refund",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "24",
          reason: "Return",
          reasonNote: "damaged goods",
        },
      ],
      "creditNoteNumber",
    )[0];
    const doc = saleDocument({
      orgId: ORG,
      kind: "credit_note",
      group,
      amounts: [{ netAmount: "10.00", categoryCode: "S", taxAmount: "2.40" }],
      contactId: "contact-7",
      exchangeRate: "1",
      pricesIncludeTax: false,
      key: "key-2",
    });
    expect(doc).toEqual({
      orgId: ORG,
      kind: "credit_note",
      origin: "import",
      contactId: "contact-7",
      issueDate: "2026-04-02",
      dueDate: undefined,
      currencyCode: "EUR",
      exchangeRate: "1",
      pricesIncludeTax: false,
      importIdempotencyKey: "key-2",
      issuer: "external",
      status: "issued",
      number: "CN-10",
      issuedAt: new Date("2026-04-02T00:00:00Z"),
      counterpartyName: "ACME Ltd",
      counterpartyTaxId: null,
      reason: "Return",
      reasonNote: "damaged goods",
      content: {
        mode: "recorded",
        lines: [
          {
            name: "Refund",
            quantity: "1",
            unitPrice: "10.00",
            unitCode: null,
            description: null,
            netAmount: "10.00",
            taxes: [
              {
                taxType: "vat",
                categoryCode: "S",
                rate: "24",
                baseAmount: "10.00",
                amount: "2.40",
              },
            ],
          },
        ],
      },
    });
  });

  it("makes an unnumbered row a draft with a due date, tax-included prices", () => {
    const group = rowsOf([
      {
        contactName: "ACME Ltd",
        issueDate: "2026-03-01",
        dueDate: "2026-03-20",
        currencyCode: "EUR",
        total: "12.40",
        itemName: "Work",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "24",
      },
    ])[0];
    const doc = saleDocument({
      orgId: ORG,
      kind: "invoice",
      group,
      amounts: [{ netAmount: "10.00", categoryCode: "S", taxAmount: "2.40" }],
      contactId: "contact-1",
      exchangeRate: "1",
      pricesIncludeTax: true,
      key: "key-3",
    });
    expect(doc).toEqual({
      orgId: ORG,
      kind: "invoice",
      origin: "import",
      contactId: "contact-1",
      issueDate: "2026-03-01",
      dueDate: "2026-03-20",
      currencyCode: "EUR",
      exchangeRate: "1",
      pricesIncludeTax: true,
      importIdempotencyKey: "key-3",
      issuer: "opentab",
      content: {
        mode: "computed",
        lines: [
          {
            name: "Work",
            quantity: "1",
            unitPrice: "10.00",
            unitCode: null,
            description: null,
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
        ],
      },
    });
  });
});

describe("blankCell", () => {
  it("refuses a contactName of only blanks", () => {
    const group = rowsOf([{ contactName: "  \u00a0 ", itemName: "Work" }])[0];
    expect(blankCell(group)).toEqual({ field: "contactName", row: 2 });
  });

  it("refuses a missing contactName", () => {
    const group = rowsOf([{ itemName: "Work" }])[0];
    expect(blankCell(group)).toEqual({ field: "contactName", row: 2 });
  });

  it("names the row whose itemName is blank", () => {
    const group = rowsOf([
      { contactName: "ACME", invoiceNumber: "INV-9", itemName: "Work" },
      { contactName: "ACME", invoiceNumber: "INV-9", itemName: "\u00a0" },
    ])[0];
    expect(blankCell(group)).toEqual({ field: "itemName", row: 3 });
  });

  it("refuses an itemName of only a zero-width space", () => {
    const group = rowsOf([{ contactName: "ACME", itemName: "\u200b" }])[0];
    expect(blankCell(group)).toEqual({ field: "itemName", row: 2 });
  });

  it("gives null for a filled group", () => {
    const group = rowsOf([{ contactName: "ACME", itemName: "Work" }])[0];
    expect(blankCell(group)).toBeNull();
  });
});

describe("unreadableField", () => {
  it("names the field whose value holds a control character", () => {
    const group = rowsOf([
      {
        ...HEAD,
        invoiceNumber: "INV-4",
        total: "12.40",
        itemName: "a\u0000b",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "24",
      },
    ])[0];
    expect(unreadableField(group)).toBe("itemName");
  });

  it("names a header-only field carried on a line", () => {
    const group = rowsOf([
      {
        ...HEAD,
        invoiceNumber: "INV-5",
        total: "12.40",
        itemName: "Work",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "24",
        contactName: "ACME\u0007",
      },
    ])[0];
    expect(unreadableField(group)).toBe("contactName");
  });

  it("accepts tab and line breaks", () => {
    const group = rowsOf([
      {
        ...HEAD,
        invoiceNumber: "INV-6",
        total: "12.40",
        itemName: "Work",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "24",
        reasonNote: "line 1\r\nline 2\ttab",
      },
    ])[0];
    expect(unreadableField(group)).toBeNull();
  });
});
