import { describe, it, expect } from "vitest";
import { validateRows } from "@/lib/import/core/validator";
import { invoicesImporter } from "@/lib/import/importers/invoices";
import { creditNotesImporter } from "@/lib/import/importers/credit-notes";
import { expensesImporter } from "@/lib/import/importers/expenses";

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
  return validateRows([row], mapping(row), importer, "org-1", format)[0];
}

const importers = [
  ["invoices", invoicesImporter, invoiceBase],
  ["credit notes", creditNotesImporter, creditBase],
  ["expenses", expensesImporter, expenseBase],
] as const;

describe.each(importers)("%s importer amounts", (_name, importer, base) => {
  it.each(["100.00", "0.10", "1234.5"])(
    "keeps %s as it was saved before",
    (total) => {
      const r = run(importer as never, { ...base, total });
      expect(r.kind).toBe("ok");
      if (r.kind === "ok") {
        expect((r.data as { total: string }).total).toBe(total);
      }
    },
  );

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
