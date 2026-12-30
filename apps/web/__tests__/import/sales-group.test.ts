import { describe, expect, it } from "vitest";
import {
  groupSaleRows,
  headerConflict,
  type SaleGroup,
} from "@/lib/import/sales/group";

function rowsOf(
  data: Record<string, unknown>[],
  numberField: "invoiceNumber" | "creditNoteNumber" = "invoiceNumber",
): SaleGroup[] {
  return groupSaleRows(
    data.map((data, index) => ({ rowNumber: index + 2, data })),
    numberField,
  );
}

describe("groupSaleRows", () => {
  it("groups rows with the same number into one group", () => {
    const groups = rowsOf([
      { invoiceNumber: "INV-1", contactName: "ACME", total: "135.30" },
      { invoiceNumber: "INV-1", contactName: "ACME", total: "135.30" },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].number).toBe("INV-1");
    expect(groups[0].lines).toHaveLength(2);
    expect(groups[0].rowNumbers).toEqual([2, 3]);
    expect(headerConflict(groups[0])).toBeNull();
  });

  it.each([
    "contactName",
    "contactVatNumber",
    "issueDate",
    "dueDate",
    "currencyCode",
    "total",
  ])("detects a conflicting %s between two rows", (field) => {
    const groups = rowsOf([
      {
        invoiceNumber: "INV-1",
        [field]: field === "total" ? "10.00" : "first",
      },
      {
        invoiceNumber: "INV-1",
        [field]: field === "total" ? "20.00" : "second",
      },
    ]);
    expect(headerConflict(groups[0])).toBe(field);
  });

  it("fills an empty header cell from a later row", () => {
    const groups = rowsOf([
      { invoiceNumber: "INV-1", contactName: "", contactVatNumber: "EL123" },
      { invoiceNumber: "INV-1", contactName: "ACME" },
    ]);
    expect(groups[0].header.contactName).toBe("ACME");
    expect(headerConflict(groups[0])).toBeNull();
  });

  it("treats 135.3 and 135.30 as the same total", () => {
    const groups = rowsOf([
      { invoiceNumber: "INV-1", total: "135.3" },
      { invoiceNumber: "INV-1", total: "135.30" },
    ]);
    expect(headerConflict(groups[0])).toBeNull();
  });

  it("merges numbers case-insensitively, keeping the first spelling", () => {
    const groups = rowsOf([
      { invoiceNumber: "inv-1" },
      { invoiceNumber: "INV-1" },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].number).toBe("inv-1");
    expect(groups[0].lines).toHaveLength(2);
  });

  it("groups rows of one number that are apart in the file", () => {
    const groups = rowsOf([
      { invoiceNumber: "A" },
      { invoiceNumber: "B" },
      { invoiceNumber: "A" },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].number).toBe("A");
    expect(groups[0].rowNumbers).toEqual([2, 4]);
    expect(groups[1].number).toBe("B");
    expect(groups[1].rowNumbers).toEqual([3]);
  });

  it.each(["parentInvoiceNumber", "reason", "reasonNote"])(
    "detects a conflicting %s between two rows of one number",
    (field) => {
      const groups = rowsOf([
        { invoiceNumber: "INV-1", [field]: "first" },
        { invoiceNumber: "INV-1", [field]: "second" },
      ]);
      expect(headerConflict(groups[0])).toBe(field);
    },
  );

  it("gives each row without a number its own group", () => {
    const groups = rowsOf([
      { invoiceNumber: "", contactName: "A" },
      { invoiceNumber: "  ", contactName: "B" },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.number)).toEqual([null, null]);
    expect(groups.map((group) => group.rowNumbers)).toEqual([[2], [3]]);
  });

  it("groups INV-1 with a trailing blank under INV-1", () => {
    const groups = rowsOf([
      { invoiceNumber: "INV-1 " },
      { invoiceNumber: "INV-1" },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].number).toBe("INV-1");
    expect(groups[0].rowNumbers).toEqual([2, 3]);
  });

  it("gives a number of only a zero-width space a group with number null", () => {
    const groups = rowsOf([{ invoiceNumber: "\u200b", contactName: "A" }]);
    expect(groups).toHaveLength(1);
    expect(groups[0].number).toBeNull();
  });
});
