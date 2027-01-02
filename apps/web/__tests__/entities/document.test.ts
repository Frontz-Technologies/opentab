import { describe, expect, it } from "vitest";
import type { Kind } from "@/lib/books";
import {
  createDocumentSchema,
  updateDocumentSchema,
} from "@/lib/entities/document";

const UUID = "11111111-1111-4111-8111-111111111111";
const line = { name: "Work", quantity: "2", unitPrice: "10.50", taxes: [] };
const base = {
  contactId: UUID,
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  lines: [line],
};
const bill = {
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  lines: [line],
  counterpartyName: "Supplier",
  number: "INV-2026/15",
};
const withLine = (extra: object) => ({
  ...base,
  lines: [{ ...line, ...extra }],
});

type Case = { label: string; input: unknown; message?: string; path?: string };
type Parser = {
  safeParse: (v: unknown) => {
    success: boolean;
    error?: { issues: { message: string; path: PropertyKey[] }[] };
  };
};

/** Asserts the refusal, and the reason word or the field when the case names one. */
function expectRefused(schema: Parser, c: Case) {
  const result = schema.safeParse(c.input);
  expect(result.success).toBe(false);
  const issues = result.error?.issues ?? [];
  expect(issues.length).toBeGreaterThan(0);
  expect(issues.map((i) => i.message)).toEqual(
    expect.arrayContaining(c.message ? [c.message] : []),
  );
  expect(issues.map((i) => i.path.join("."))).toEqual(
    expect.arrayContaining(c.path ? [c.path] : []),
  );
}

const expectAccepted = (schema: Parser, input: unknown) =>
  expect(schema.safeParse(input).success).toBe(true);

describe("create invoice input", () => {
  const schema = createDocumentSchema("invoice");
  it.each([
    ["the base document", base],
    ["a due date on the issue date", { ...base, dueDate: "2026-03-10" }],
    ["4 decimals of quantity", withLine({ quantity: "1.2345" })],
    ["6 decimals of price", withLine({ unitPrice: "0.000001" })],
    [
      "a VAT row",
      withLine({ taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }] }),
    ],
    ["no lines (an empty draft)", { ...base, lines: [] }],
    [
      "1000 lines",
      { ...base, lines: Array.from({ length: 1000 }, () => line) },
    ],
    [
      "what get returns for an exempt line, null text included",
      withLine({
        id: UUID,
        position: 1,
        netAmount: "21.00",
        description: null,
        productId: null,
        unitCode: null,
        taxes: [
          {
            taxType: "vat",
            categoryCode: "E",
            rate: "0",
            exemptionReasonCode: "VATEX-EU-132",
            exemptionReasonText: null,
            amount: "0.00",
          },
        ],
      }),
    ],
  ])("accepts %s", (_label, input) => expectAccepted(schema, input));

  it("turns blank text into null", () => {
    const r = schema.safeParse({ ...base, notes: "  " });
    expect(r.success && r.data.notes).toBeNull();
  });

  const taxes = (n: number) =>
    Array.from({ length: n }, () => ({
      taxType: "vat",
      categoryCode: "S",
      rate: "24",
    }));
  it.each<Case>([
    {
      label: "a date that does not exist",
      input: { ...base, issueDate: "2026-02-30" },
      path: "issueDate",
    },
    {
      label: "a date in another format",
      input: { ...base, issueDate: "10/03/2026" },
      path: "issueDate",
    },
    {
      label: "a lowercase currency",
      input: { ...base, currencyCode: "eur" },
      path: "currencyCode",
    },
    {
      label: "no contact",
      input: { ...base, contactId: undefined },
      message: "contact_required",
    },
    { label: "a purchase field", input: { ...base, counterpartyName: "S" } },
    { label: "a quote field", input: { ...base, validUntil: "2026-04-01" } },
    { label: "a decimal comma", input: withLine({ quantity: "1,5" }) },
    {
      label: "5 decimals of quantity",
      input: withLine({ quantity: "1.23456" }),
    },
    { label: "a negative quantity", input: withLine({ quantity: "-1" }) },
    { label: "an exponent", input: withLine({ unitPrice: "1e3" }) },
    { label: "a number for a price", input: withLine({ unitPrice: 5 }) },
    { label: "a blank line name", input: withLine({ name: "   " }) },
    {
      label: "a 256 character name",
      input: withLine({ name: "x".repeat(256) }),
    },
    { label: "an unknown line field", input: withLine({ foo: "bar" }) },
    { label: "6 taxes on a line", input: withLine({ taxes: taxes(6) }) },
    {
      label: "a rate above 100",
      input: withLine({
        taxes: [{ taxType: "vat", categoryCode: "S", rate: "100.1" }],
      }),
    },
    {
      label: "50,001 characters of notes",
      input: { ...base, notes: "n".repeat(50_001) },
    },
    {
      label: "1001 lines",
      input: { ...base, lines: Array.from({ length: 1001 }, () => line) },
    },
    {
      label: "a line without its taxes (an empty list says none)",
      input: { ...base, lines: [{ name: "W", quantity: "1", unitPrice: "1" }] },
    },
    { label: "a zero exchange rate", input: { ...base, exchangeRate: "0" } },
    {
      label: "a boolean sent as text",
      input: { ...base, pricesIncludeTax: "false" },
    },
  ])("refuses $label", (c) => expectRefused(schema, c));
});

describe("the amounts a stored row sends back", () => {
  const schema = createDocumentSchema("invoice");
  const tax = { taxType: "vat", categoryCode: "S", rate: "24" };
  const sent = (field: string, value: string) =>
    field === "netAmount"
      ? withLine({ netAmount: value })
      : withLine({ taxes: [{ ...tax, [field]: value }] });
  const path = (field: string) =>
    field === "netAmount" ? "lines.0.netAmount" : `lines.0.taxes.0.${field}`;

  it.each(["amount", "baseAmount", "netAmount"])(
    "takes %s as a plain signed decimal only",
    (field) => {
      expectRefused(schema, {
        label: field,
        input: sent(field, "1e3"),
        message: "number_invalid",
        path: path(field),
      });
      for (const value of ["24.00", "-5.00", "0", "1234567890123.4567"]) {
        expectAccepted(schema, sent(field, value));
      }
    },
  );
});

describe("create input by kind", () => {
  it.each<[Kind, unknown]>([
    ["quote", { ...base, validUntil: "2026-04-01" }],
    ["credit_note", { ...base, reason: "return" }],
    ["bill", bill],
    ["supplier_credit", { ...base, reason: "return" }],
    ["proforma", { ...base, validUntil: "2026-04-01" }],
    ["debit_note", { ...base, dueDate: "2026-03-20" }],
  ])("accepts a %s", (kind, input) =>
    expectAccepted(createDocumentSchema(kind), input),
  );

  it.each<[Kind, Case]>([
    ["quote", { label: "no validity date", input: base }],
    ["credit_note", { label: "no reason", input: base }],
    [
      "credit_note",
      { label: "a blank reason", input: { ...base, reason: " " } },
    ],
    [
      "credit_note",
      {
        label: "a due date",
        input: { ...base, reason: "r", dueDate: "2026-04-01" },
      },
    ],
    [
      "bill",
      {
        label: "a bad number",
        input: { ...bill, number: "INV\u00007" },
        message: "number_format_invalid",
      },
    ],
    ["bill", { label: "a series", input: { ...bill, seriesId: UUID } }],
    [
      "invoice",
      { label: "a supplier number", input: { ...base, number: "A1" } },
    ],
    ["invoice", { label: "a category", input: { ...base, categoryId: UUID } }],
    [
      "supplier_credit",
      {
        label: "a due date",
        input: { ...base, reason: "r", dueDate: "2026-04-01" },
      },
    ],
    [
      "proforma",
      { label: "a due date", input: { ...base, dueDate: "2026-04-01" } },
    ],
  ])("%s refuses %#", (kind, c) =>
    expectRefused(createDocumentSchema(kind), c),
  );
});

describe("update input", () => {
  const schema = updateDocumentSchema("invoice");
  it.each([
    [{ id: UUID, notes: "x" }],
    [{ id: UUID, lines: [] }],
    [{ id: UUID, dueDate: null }],
  ])("accepts %j", (input) => expectAccepted(schema, input));

  it("turns blank text into null", () => {
    const r = schema.safeParse({ id: UUID, notes: "" });
    expect(r.success && r.data.notes).toBeNull();
  });

  it.each<Case>([
    {
      label: "a new currency with a null rate",
      input: { id: UUID, currencyCode: "USD", exchangeRate: null },
      path: "exchangeRate",
    },
    {
      label: "nothing to change",
      input: { id: UUID },
      message: "nothing_to_change",
    },
    { label: "a number", input: { id: UUID, number: "A1" } },
    { label: "a series", input: { id: UUID, seriesId: UUID } },
  ])("refuses $label", (c) => expectRefused(schema, c));
});

describe("update currency", () => {
  it("accepts a new currency with or without a rate (the capability looks it up)", () => {
    expectAccepted(updateDocumentSchema("invoice"), {
      id: UUID,
      currencyCode: "USD",
    });
    expectAccepted(updateDocumentSchema("invoice"), {
      id: UUID,
      currencyCode: "USD",
      exchangeRate: "1.08",
    });
  });
});

describe("what an update leaves as it is", () => {
  const schema = updateDocumentSchema("bill");
  it("takes a stored note of any length up to the cap, a line description as written, and a bill's number as it is", () => {
    const long = "n".repeat(4500);
    const r = schema.safeParse({
      id: UUID,
      notes: long,
      number: "ΤΙΜ (12)",
      lines: [{ ...line, description: "  Rent  " }],
    });
    expect(r.success && [r.data.notes, r.data.number]).toEqual([
      long,
      "ΤΙΜ (12)",
    ]);
    expect(r.success && r.data.lines?.[0].description).toBe("  Rent  ");
    // Only "" is no description; blanks stay as sent. The cap holds.
    const blank = schema.safeParse({
      id: UUID,
      lines: [
        { ...line, description: "   " },
        { ...line, description: "" },
      ],
    });
    expect(
      blank.success && blank.data.lines?.map((l) => l.description),
    ).toEqual(["   ", null]);
    expectRefused(schema, {
      label: "50,001 characters",
      input: { id: UUID, notes: "n".repeat(50_001) },
      path: "notes",
    });
  });
  it("a sale takes no number on update, a quote and a credit note keep theirs", () => {
    for (const kind of ["invoice", "credit_note", "quote"] as const) {
      expectRefused(updateDocumentSchema(kind), {
        label: kind,
        input: { id: UUID, number: "A1" },
      });
    }
  });
});

describe("a supplier's own number is taken as written", () => {
  const made = (number: string) =>
    createDocumentSchema("bill").safeParse({ ...bill, number });

  it.each(["#4471", "INV:7", "2026(12)", "###"])("takes %s", (number) => {
    expect(made(number).data).toMatchObject({ number });
  });

  it("trims it, and takes a blank one as none", () => {
    expect(made("  #4471 ").data).toMatchObject({ number: "#4471" });
    expect(made("   ").data?.number).toBeUndefined();
  });

  it("refuses one past 100 characters or with a control character", () => {
    expect(made("7".repeat(101)).success).toBe(false);
    expect(made("7\n8").success).toBe(false);
  });
});
