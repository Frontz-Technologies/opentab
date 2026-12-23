import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  lineSchema,
  salesLineSchema,
  lineErrorsOf,
  NAME_INVALID_MESSAGE,
} from "@/lib/entities/document-line";
import { createInvoiceSchema } from "@/lib/entities/invoice";
import { createExpenseSchema } from "@/lib/entities/expense";
import { NUMBER_INVALID_MESSAGE } from "@/lib/entities/number-input";

const line = {
  sortOrder: 0,
  name: "Paper",
  quantity: "2",
  unitPrice: "10.00",
  taxRate: "24.00",
};
const FIELDS = ["quantity", "unitPrice", "taxRate"] as const;
const BAD: Array<[string, unknown]> = [
  ["missing", undefined],
  ["empty", ""],
  ["blank", " "],
  ["null", null],
  ["text", "abc"],
  ["false", false],
  ["true", true],
  ["[]", []],
  ["[5]", [5]],
  ["{}", {}],
  ["-5", -5],
  ['"-5"', "-5"],
];

const invoice = {
  contactId: "11111111-1111-4111-8111-111111111111",
  issueDate: "2026-03-10",
  contactName: "Acme",
};
const expense = {
  categoryId: "c",
  expenseDate: "2026-03-10",
};

describe.each([
  ["lineSchema", lineSchema],
  ["salesLineSchema", salesLineSchema],
])("%s", (_name, schema) => {
  for (const field of FIELDS) {
    it.each(BAD)(`refuses ${field}: %s`, (_label, bad) => {
      const input: Record<string, unknown> = { ...line, [field]: bad };
      if (bad === undefined) delete input[field];
      const r = z.array(schema).safeParse([line, input]);
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues.map((i) => i.path.join("."))).toEqual([
          `1.${field}`,
        ]);
        expect(r.error.issues[0].message).toBe(NUMBER_INVALID_MESSAGE);
      }
    });

    it(`keeps 0 and "0" in ${field}`, () => {
      for (const zero of [0, "0", "0.00"]) {
        const r = schema.safeParse({ ...line, [field]: zero });
        expect(r.success).toBe(true);
        if (r.success) expect(r.data[field]).toBe("0");
      }
    });
  }

  it("refuses a blank name and more decimals than the field holds", () => {
    expect(schema.safeParse({ ...line, name: " " }).success).toBe(false);
    expect(schema.safeParse({ ...line, unitPrice: "0.9975" }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ...line, taxRate: "12.345" }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ...line, quantity: "1.23456" }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ...line, quantity: "1,234" }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ...line, quantity: "1.2345" }).success).toBe(
      true,
    );
  });
});

describe("the documents use the same line check", () => {
  it("createInvoiceSchema refuses an empty rate, accepts a 0 rate", () => {
    const make = (taxRate: unknown) =>
      createInvoiceSchema.safeParse({
        ...invoice,
        items: [{ ...line, taxRate }],
      });
    expect(make("").success).toBe(false);
    expect(make(undefined).success).toBe(false);
    const zero = make("0");
    expect(zero.success).toBe(true);
    if (zero.success) expect(zero.data.items[0].taxRate).toBe("0");
  });

  it("createExpenseSchema refuses an empty price, accepts a 0 price", () => {
    const make = (unitPrice: unknown) =>
      createExpenseSchema.safeParse({
        ...expense,
        items: [{ ...line, unitPrice }],
      });
    expect(make("").success).toBe(false);
    expect(make(null).success).toBe(false);
    expect(make("0").success).toBe(true);
  });
});

describe("lineErrorsOf", () => {
  it("is null when every line is fine, and counts 0 as a value", () => {
    expect(
      lineErrorsOf([line, { ...line, unitPrice: "0", taxRate: "0" }]),
    ).toBeNull();
  });

  it("lists the refused fields of each row, in field order", () => {
    expect(
      lineErrorsOf([
        line,
        { ...line, taxRate: "", quantity: "abc" },
        { ...line, name: "" },
      ]),
    ).toEqual([[], ["quantity", "taxRate"], ["name"]]);
  });

  it("checks a line of a form: extra fields and number sortOrder are fine", () => {
    expect(
      lineErrorsOf([
        { ...line, id: "x", taxAmount: "", lineTotal: "", productId: "" },
      ]),
    ).toBeNull();
  });

  it("takes another schema", () => {
    expect(
      lineErrorsOf([{ ...line, productId: "not-a-uuid" }], salesLineSchema),
    ).not.toBeNull();
  });
});

describe("long text", () => {
  it("a price of over 32 characters says number_invalid, not Too big", () => {
    const r = lineSchema.safeParse({ ...line, unitPrice: "1".repeat(40) });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.map((i) => i.message)).toEqual([
        NUMBER_INVALID_MESSAGE,
      ]);
    }
  });

  it("a name of 256 characters is a wrong name, with a fixed code", () => {
    const r = lineSchema.safeParse({ ...line, name: "n".repeat(256) });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.map((i) => i.message)).toEqual([
        NAME_INVALID_MESSAGE,
      ]);
    }
    expect(lineErrorsOf([{ ...line, name: "n".repeat(256) }])).toEqual([
      ["name"],
    ]);
    expect(lineErrorsOf([{ ...line, name: " " }])).toEqual([["name"]]);
  });
});
