import { describe, it, expect } from "vitest";
import { validateRows } from "@/lib/import/core/validator";
import { invoicesImporter } from "@/lib/import/importers/invoices";
import { creditNotesImporter } from "@/lib/import/importers/credit-notes";
import { expensesImporter } from "@/lib/import/importers/expenses";

const texts = {
  missing: (field: string) => `${field}: the amount is missing`,
  ambiguous: (field: string, value: string) =>
    `${field}: "${value}" is ambiguous`,
  unreadable: (field: string, value: string) =>
    `${field}: "${value}" is not an amount`,
  tooHigh: (field: string, value: string, max: number) =>
    `${field}: "${value}" is more than ${max}`,
  lineTotalTooHigh: (value: string, max: number) =>
    `lineTotal: "${value}" is more than ${max}`,
  nameTooLong: (max: number) => `name is longer than ${max}`,
  invalidDate: () => "invalid date",
  textTooLong: (max: number) => `longer than ${max}`,
  taxExceedsTotal: () => "tax is more than the total",
};

const invoiceBase = {
  issueDate: "2026-04-26",
  contactName: "Acme Co",
  itemName: "Hours",
  quantity: "1",
  unitPrice: "10",
  taxRate: "24",
  total: "10",
};
const creditBase = { ...invoiceBase, reason: "return" };
const expenseBase = { expenseDate: "2026-04-26", total: "10" };

function mapping(row: Record<string, string>) {
  return Object.fromEntries(Object.keys(row).map((k) => [k, k]));
}
function run(
  importer: Parameters<typeof validateRows>[2],
  row: Record<string, string>,
  format: "us" | "eu" | "fr" = "us",
) {
  return validateRows([row], mapping(row), importer, "org-1", format, texts)[0];
}

const importers = [
  ["invoices", invoicesImporter, invoiceBase],
  ["credit notes", creditNotesImporter, creditBase],
  ["expenses", expensesImporter, expenseBase],
] as const;

describe.each(importers)("%s importer amounts", (_name, importer, base) => {
  it.each(["100.00", "0.10", "1234.5"])("saves %s unchanged", (total) => {
    const r = run(importer as never, { ...base, total });
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") {
      expect((r.data as { total: string }).total).toBe(total);
    }
  });

  it("reads 1.234,56 (eu) and 1,234.56 (us) as the same amount", () => {
    const eu = run(importer as never, { ...base, total: "1.234,56" }, "eu");
    const us = run(importer as never, { ...base, total: "1,234.56" }, "us");
    expect(eu.kind).toBe("ok");
    expect(us.kind).toBe("ok");
    if (eu.kind === "ok" && us.kind === "ok") {
      expect((eu.data as { total: string }).total).toBe("1234.56");
      expect(us.data).toEqual(eu.data);
    }
  });

  it.each(["abc", "1.2.3", "12a", "1e5", "(12.50)", "-5"])(
    "blocks the row when the total is %s, never saves 0",
    (total) => {
      const r = run(importer as never, { ...base, total });
      expect(r.kind).toBe("blocked");
      if (r.kind === "blocked") {
        expect(r.rowNumber).toBe(2);
        expect(r.messages.join(" ")).toContain("total:");
      }
    },
  );

  it("blocks the row when the total column is missing", () => {
    const { total: _t, ...rest } = base;
    const r = run(importer as never, rest);
    expect(r.kind).toBe("blocked");
    if (r.kind === "blocked")
      expect(r.messages).toContain("total: the amount is missing");
  });
});

describe("invoices importer lines", () => {
  it.each(["quantity", "unitPrice", "taxRate"])(
    "blocks a missing %s instead of defaulting it",
    (field) => {
      const row: Record<string, string> = { ...invoiceBase };
      delete row[field];
      expect(run(invoicesImporter, row).kind).toBe("blocked");
    },
  );

  it("keeps one dedupe key for 100.00 and 100 on a number-less invoice", () => {
    const a = run(invoicesImporter, { ...invoiceBase, total: "100.00" });
    const b = run(invoicesImporter, { ...invoiceBase, total: "100" });
    if (a.kind !== "ok" || b.kind !== "ok") throw new Error("rows should pass");
    expect(a.idempotencyKey).toBe(b.idempotencyKey);
  });

  it("refuses 1.234 in us format and reads it as 1234 in eu format", () => {
    expect(run(invoicesImporter, { ...invoiceBase, total: "1.234" }).kind).toBe(
      "blocked",
    );
    const eu = run(invoicesImporter, { ...invoiceBase, total: "1.234" }, "eu");
    expect(eu.kind === "ok" && eu.data.total).toBe("1234");
  });
});

// Every amount column, not only the total, reads 1.234,56 (eu) and
// 1,234.56 (us) as the same number.
const amountColumns = [
  [
    "invoices",
    invoicesImporter,
    invoiceBase,
    ["quantity", "taxRate", "total", "unitPrice"],
  ],
  [
    "credit notes",
    creditNotesImporter,
    creditBase,
    ["quantity", "taxRate", "total", "unitPrice"],
  ],
  [
    "expenses",
    expensesImporter,
    { ...expenseBase, subtotal: "1", taxAmount: "1" },
    ["subtotal", "taxAmount", "total"],
  ],
] as const;

describe.each(amountColumns)(
  "%s amount columns",
  (_n, importer, base, expectedFields) => {
    const fields = Object.keys(
      (importer as { amountFields?: Record<string, number> }).amountFields ??
        {},
    ).sort();
    it("reads exactly these columns as amounts", () => {
      expect(fields).toEqual([...expectedFields]);
    });

    it.each(fields)("reads %s in eu and us format", (field) => {
      const [euText, usText, saved] =
        field === "taxRate"
          ? ["5,5", "5.5", "5.5"]
          : field === "quantity"
            ? ["1.234,5", "1,234.5", "1234.5"]
            : ["1.234,56", "1,234.56", "1234.56"];
      const eu = run(importer as never, { ...base, [field]: euText }, "eu");
      const us = run(importer as never, { ...base, [field]: usText }, "us");
      expect(eu.kind).toBe("ok");
      if (eu.kind === "ok" && us.kind === "ok") {
        expect((eu.data as Record<string, string>)[field]).toBe(saved);
        expect(us.data).toEqual(eu.data);
      } else {
        throw new Error("both rows should pass");
      }
    });

    it.each(fields)("blocks an unreadable %s", (field) => {
      expect(run(importer as never, { ...base, [field]: "12a" }).kind).toBe(
        "blocked",
      );
    });
  },
);

describe("quantity and tax rate", () => {
  it.each([
    ["1.000", "eu"],
    ["2.500", "eu"],
    ["1,000", "us"],
    ["2,500", "us"],
  ] as const)(
    "blocks a quantity of %s (%s) that could be thousands or decimals",
    (q, f) => {
      expect(
        run(invoicesImporter, { ...invoiceBase, quantity: q }, f).kind,
      ).toBe("blocked");
      expect(
        run(creditNotesImporter, { ...creditBase, quantity: q }, f).kind,
      ).toBe("blocked");
      const r = run(invoicesImporter, { ...invoiceBase, quantity: q }, f);
      expect(r.kind === "blocked" && r.messages).toEqual([
        texts.ambiguous("quantity", q),
      ]);
    },
  );

  it.each([
    ["2.500", "eu"],
    ["1,000", "us"],
  ] as const)(
    "asks about a tax rate of %s (%s), not 'more than 100'",
    (rate, f) => {
      const r = run(invoicesImporter, { ...invoiceBase, taxRate: rate }, f);
      expect(r.kind === "blocked" && r.messages).toEqual([
        texts.ambiguous("taxRate", rate),
      ]);
    },
  );

  it("reads a quantity of 1.5 in us format", () => {
    const us = run(invoicesImporter, { ...invoiceBase, quantity: "1.5" });
    expect(us.kind === "ok" && us.data.quantity).toBe("1.5");
  });

  it("accepts 24% as 24 and blocks a rate over 100 with its own message", () => {
    const ok = run(invoicesImporter, { ...invoiceBase, taxRate: "24%" });
    expect(ok.kind === "ok" && ok.data.taxRate).toBe("24");
    const high = run(
      invoicesImporter,
      { ...invoiceBase, taxRate: "1.234,5" },
      "eu",
    );
    expect(high.kind === "blocked" && high.messages).toEqual([
      texts.tooHigh("taxRate", "1.234,5", 100),
    ]);
  });
});
