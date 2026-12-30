import { describe, expect, it } from "vitest";
import { saleAmounts } from "@/lib/import/sales/amounts";
import { groupSaleRows, type SaleGroup } from "@/lib/import/sales/group";
import {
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

  it("compares contact names by their key", () => {
    expect(key(unnumbered({ contactName: "ACME  Ltd" }))).toBe(
      key(unnumbered({ contactName: "Acme Ltd" })),
    );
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
