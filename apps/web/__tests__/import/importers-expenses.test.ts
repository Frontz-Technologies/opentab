import { describe, it, expect } from "vitest";
import { autoMap } from "../../lib/import/core/mapper";
import { expensesImporter } from "../../lib/import/importers/expenses";

describe("expenses importer descriptor", () => {
  it("requires expenseDate + total", () => {
    const r = expensesImporter.rowSchema.safeParse({});
    expect(r.success).toBe(false);
  });

  it("accepts a minimum-viable row (date + total)", () => {
    const r = expensesImporter.rowSchema.safeParse({
      expenseDate: "2026-04-25",
      total: "100.00",
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(
        (r.data as { currencyCode?: string }).currencyCode,
      ).toBeUndefined();
    }
  });

  it("idempotency key includes date + total + supplier hint + number", () => {
    const k = expensesImporter.idempotencyKeyParts(
      {
        expenseDate: "2026-04-25",
        total: "100.00",
        supplierName: "AWS",
        supplierInvoiceNumber: "EXP-0001",
      } as never,
      "org-1",
    );
    const joined = k.join("|");
    expect(joined).toContain("2026-04-25");
    expect(joined).toContain("100.00");
    expect(joined).toContain("aws");
    expect(joined).toContain("EXP-0001");
  });

  it.each(["invoice number", "ref", "reference", "number"])(
    "maps the %s column to the supplier's invoice number",
    (header) => {
      expect(autoMap([header], expensesImporter.aliases)[header]).toBe(
        "supplierInvoiceNumber",
      );
    },
  );

  it("maps a column named like the field, as in the sample file", () => {
    expect(
      autoMap(["supplierInvoiceNumber"], expensesImporter.aliases)
        .supplierInvoiceNumber,
    ).toBe("supplierInvoiceNumber");
  });

  it("never lets the AI matcher fill the supplier's invoice number unasked", () => {
    const f = expensesImporter.fields.find(
      (x) => x.name === "supplierInvoiceNumber",
    );
    expect(f?.confirmOnly).toBe(true);
    expect(f?.hint).toMatch(/supplier/i);
  });

  it("does not map an own-app expense number column", () => {
    expect(
      autoMap(["expense number"], expensesImporter.aliases)["expense number"],
    ).toBeNull();
  });
});
