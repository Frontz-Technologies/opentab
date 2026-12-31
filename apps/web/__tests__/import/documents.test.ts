import { describe, it, expect } from "vitest";
import {
  blockIncompleteGroups,
  blockMixedCurrencies,
  blockOverflowingTax,
  documentNumbers,
  documentSettler,
} from "@/lib/import/core/documents";
import {
  groupRowsByInvoice,
  invoiceRowSchema,
  invoicesImporter,
} from "@/lib/import/importers/invoices";
import {
  creditNoteRowSchema,
  creditNotesImporter,
} from "@/lib/import/importers/credit-notes";

const refused = (n: string, r: number) => ({
  key: `${n} refused by row ${r}`,
});
const ok = (rowNumber: number) => ({
  kind: "ok" as const,
  rowNumber,
  data: {},
  idempotencyKey: "k",
});
const blocked = (rowNumber: number) => ({
  kind: "blocked" as const,
  rowNumber,
  raw: {},
  messages: [{ key: "bad" }],
});

describe("documentNumbers", () => {
  it("maps row numbers via the header mapped to the field", () => {
    const fileRows = [
      { colA: "1", colB: "x" },
      { colA: "2", colB: "y" },
    ];
    const m = documentNumbers(
      fileRows,
      { colA: "number", colB: "other" },
      "number",
    );
    expect(m.get(2)).toBe("1");
    expect(m.get(3)).toBe("2");
  });

  it("gives undefined for an empty cell", () => {
    const m = documentNumbers([{ colA: "" }], { colA: "number" }, "number");
    expect(m.get(2)).toBeUndefined();
  });

  it("gives undefined everywhere when the field is not mapped", () => {
    const m = documentNumbers([{ colA: "1" }], { colA: "other" }, "number");
    expect(m.get(2)).toBeUndefined();
  });

  it("reads invisible characters at the ends away", () => {
    const m = documentNumbers(
      [{ n: "INV-1 " }, { n: "inv-1" }, { n: "\u200bINV-1" }],
      { n: "number" },
      "number",
    );
    expect(m.get(2)).toBe(m.get(3));
    expect(m.get(3)).toBe(m.get(4));
    expect(m.get(4)).toBe("inv-1");
  });

  it("gives undefined for a cell of only a zero-width space", () => {
    const m = documentNumbers([{ n: "\u200b" }], { n: "number" }, "number");
    expect(m.get(2)).toBeUndefined();
  });
});

describe("document numbers", () => {
  it("groups INV-1 and inv-1 as one document", () => {
    const m = documentNumbers(
      [{ n: "INV-1" }, { n: "inv-1" }],
      { n: "number" },
      "number",
    );
    expect(m.get(2)).toBe(m.get(3));
  });
});

describe("documentSettler", () => {
  it("shows the number as the first row wrote it", () => {
    const fileRows = [{ n: "INV-1" }, { n: "inv-1" }];
    const settle = documentSettler(
      "invoices",
      fileRows,
      { n: "invoiceNumber" },
      new Set(),
    );
    const rows = [ok(2), { ...blocked(3) }];
    const out = settle(rows);
    expect(out[0]).toMatchObject({
      messages: [
        {
          key: "errorDocumentRefused",
          values: { number: "INV-1", row: 3 },
        },
      ],
    });
  });
});

describe("a number of only blanks", () => {
  const base = {
    issueDate: "2026-03-01",
    contactName: "ACME Ltd",
    total: "12.40",
    itemName: "Work",
    quantity: "1",
    unitPrice: "12.40",
    taxRate: "0",
  };
  const blankRows = [{ invoiceNumber: " " }, { invoiceNumber: " " }];

  it("reads a quoted blank invoice number as no number", () => {
    const first = invoiceRowSchema.safeParse({ ...base, invoiceNumber: " " });
    const second = invoiceRowSchema.safeParse({
      ...base,
      invoiceNumber: " ",
      issueDate: "not a date",
    });
    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    if (!first.success) return;
    expect(first.data.invoiceNumber).toBeUndefined();

    const settle = documentSettler(
      "invoices",
      blankRows,
      { invoiceNumber: "invoiceNumber" },
      new Set(),
    );
    const out = settle([ok(2), blocked(3)]);
    expect(out.map((r) => r.kind)).toEqual(["ok", "blocked"]);
    expect(out[0]).toEqual(ok(2));
    expect(out[1]).toEqual(blocked(3));
    const numbers = documentNumbers(
      blankRows,
      { invoiceNumber: "invoiceNumber" },
      "invoiceNumber",
    );
    expect(numbers.get(2)).toBeUndefined();

    const groups = groupRowsByInvoice([first.data]);
    expect(groups).toHaveLength(1);
    expect(groups[0].header.invoiceNumber).toBeUndefined();
  });

  it("gives one idempotency key to a number with a blank at the end", () => {
    const parts = (n: string) =>
      invoicesImporter.idempotencyKeyParts(
        invoiceRowSchema.parse({ ...base, invoiceNumber: n }),
        "org-1",
      );
    expect(parts("INV-1 ")).toEqual(parts("INV-1"));
    expect(parts("INV-1")).not.toEqual(parts("INV-2"));
  });

  it("reads a quoted blank credit note number the same way", () => {
    const first = creditNoteRowSchema.safeParse({
      ...base,
      reason: "return",
      creditNoteNumber: " ",
    });
    const second = creditNoteRowSchema.safeParse({
      ...base,
      reason: "return",
      creditNoteNumber: " ",
      issueDate: "not a date",
    });
    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    if (!first.success) return;
    expect(first.data.creditNoteNumber).toBeUndefined();
    const parts = (n: string) =>
      creditNotesImporter.idempotencyKeyParts(
        creditNoteRowSchema.parse({
          ...base,
          reason: "return",
          creditNoteNumber: n,
        }),
        "org-1",
      );
    expect(parts("CN-1 ")).toEqual(parts("CN-1"));
  });
});

describe("documentSettler tax limit", () => {
  it("refuses both lines of a document whose tax adds up past the limit", () => {
    const fileRows = [{ n: "INV-1" }, { n: "INV-1" }];
    const settle = documentSettler(
      "invoices",
      fileRows,
      { n: "invoiceNumber" },
      new Set(),
    );
    const line = (rowNumber: number) => ({
      ...ok(rowNumber),
      data: { quantity: "1", unitPrice: "5000000000", taxRate: "100" },
    });
    const out = settle([line(2), line(3)]);
    expect(out.map((r) => r.kind)).toEqual(["blocked", "blocked"]);
    expect(out[1]).toMatchObject({
      messages: [
        {
          key: "errorDocumentTaxTooHigh",
          values: { number: "INV-1", max: 9999999999.99 },
        },
      ],
    });
  });
});

describe("blockMixedCurrencies", () => {
  const withCurrency = (rowNumber: number, currencyCode: string) => ({
    ...ok(rowNumber),
    data: { currencyCode },
  });
  const mixedText = (n: string, rows: string) => ({
    key: `${n} mixed ${rows}`,
  });

  it("refuses every row of a document with two currencies, naming the rows", () => {
    const numbers = new Map([
      [2, "a"],
      [3, "a"],
      [4, "b"],
    ]);
    const out = blockMixedCurrencies(
      [withCurrency(2, "EUR"), withCurrency(3, "USD"), withCurrency(4, "USD")],
      numbers,
      [{}, {}, {}],
      mixedText,
    );
    expect(out[0]).toMatchObject({
      kind: "blocked",
      messages: [{ key: "a mixed 2, 3" }],
    });
    expect(out[1]).toMatchObject({
      kind: "blocked",
      messages: [{ key: "a mixed 2, 3" }],
    });
    expect(out[2].kind).toBe("ok");
  });

  it("leaves a document with one currency alone", () => {
    const numbers = new Map([
      [2, "a"],
      [3, "a"],
    ]);
    const rows = [withCurrency(2, "EUR"), withCurrency(3, "EUR")];
    expect(blockMixedCurrencies(rows, numbers, [], mixedText)).toEqual(rows);
  });
});

describe("blockIncompleteGroups", () => {
  const fileRows = [{ a: "1" }, { a: "2" }, { a: "3" }];

  it("refuses every row of a document with a blocked row, naming it", () => {
    const numbers = new Map([
      [2, "A"],
      [3, "A"],
      [4, "B"],
    ]);
    const { rows } = blockIncompleteGroups(
      [ok(2), blocked(3), ok(4)],
      numbers,
      new Set(),
      fileRows,
      refused,
    );
    expect(rows[0]).toEqual({
      kind: "blocked",
      rowNumber: 2,
      raw: { a: "1" },
      messages: [refused("A", 3)],
    });
    expect(rows[1]).toEqual(blocked(3));
    expect(rows[2]).toEqual(ok(4));
  });

  it("skips the whole document when one row is unticked", () => {
    const numbers = new Map([
      [2, "A"],
      [3, "A"],
    ]);
    const out = blockIncompleteGroups(
      [ok(2), ok(3)],
      numbers,
      new Set([2]),
      [],
      refused,
    );
    expect(out.rows).toEqual([]);
    expect(out.skipped).toEqual(new Set([2, 3]));
  });

  it("drops an unticked blocked row instead of returning it as blocked", () => {
    const numbers = new Map([
      [2, "A"],
      [3, "A"],
    ]);
    const out = blockIncompleteGroups(
      [blocked(2), ok(3)],
      numbers,
      new Set([2]),
      [],
      refused,
    );
    expect(out.rows).toEqual([]);
    expect(out.skipped).toEqual(new Set([2, 3]));
  });

  it("leaves rows without a number alone", () => {
    const numbers = new Map<number, string | undefined>([
      [2, undefined],
      [3, undefined],
    ]);
    const { rows } = blockIncompleteGroups(
      [ok(2), blocked(3)],
      numbers,
      new Set(),
      [],
      refused,
    );
    expect(rows).toEqual([ok(2), blocked(3)]);
  });

  it("gives the same result when run again on its own output", () => {
    const numbers = new Map([
      [2, "A"],
      [3, "A"],
      [4, "B"],
    ]);
    const first = blockIncompleteGroups(
      [ok(2), blocked(3), ok(4)],
      numbers,
      new Set(),
      fileRows,
      refused,
    );
    const second = blockIncompleteGroups(
      first.rows,
      numbers,
      first.skipped,
      fileRows,
      refused,
    );
    expect(second.rows).toEqual(first.rows);
    expect(second.skipped).toEqual(first.skipped);
  });
});

describe("blockOverflowingTax", () => {
  // 5,000,000,000 net at 100% is 5,000,000,000 of tax per line.
  const line = (rowNumber: number, unitPrice = "5000000000") => ({
    ...ok(rowNumber),
    data: { quantity: "1", unitPrice, taxRate: "100" },
  });
  const numbers = new Map<number, string | undefined>([
    [2, "a"],
    [3, "a"],
    [4, "b"],
    [5, "b"],
    [6, undefined],
  ]);
  const text = (n: string, max: number) => ({ key: `${n} over ${max}` });

  it("blocks every row of a document whose tax adds up past the limit, and no other", () => {
    const rows = [line(2), line(3), line(4, "100"), line(5, "100"), line(6)];
    const out = blockOverflowingTax(rows, numbers, [], text);
    expect(out[0]).toMatchObject({
      kind: "blocked",
      messages: [{ key: "a over 9999999999.99" }],
    });
    expect(out[1].kind).toBe("blocked");
    expect(out[2].kind).toBe("ok");
    expect(out[3].kind).toBe("ok");
    expect(out[4].kind).toBe("ok");
  });

  it("keeps a document whose tax adds up to exactly the limit", () => {
    const rows = [line(2, "5000000000"), line(3, "4999999999.99")];
    const out = blockOverflowingTax(rows, numbers, [], text);
    expect(out.map((r) => r.kind)).toEqual(["ok", "ok"]);
  });
});

describe("two columns for the document number", () => {
  const mapping = { No: "invoiceNumber", Number: "invoiceNumber" };
  const fileRows = [
    { No: "1", Number: "X-1" },
    { No: "2", Number: "X-1" },
    { No: "3", Number: "" },
  ];

  it("reads the cell the row's data holds", () => {
    expect([
      ...documentNumbers(fileRows, mapping, "invoiceNumber").values(),
    ]).toEqual(["x-1", "x-1", "3"]);
  });
});
