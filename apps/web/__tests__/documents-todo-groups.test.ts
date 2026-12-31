import { describe, it, expect } from "vitest";
import {
  groupExceptions,
  groupKey,
  TODO_GROUP_LIMIT,
  type ExceptionRow,
} from "@/lib/documents";

function row(
  kind: ExceptionRow["kind"],
  flagKind: string | null = null,
  id = Math.random().toString(),
): ExceptionRow {
  return {
    kind,
    expenseId: id,
    relatedDocumentId: null,
    invoiceId: null,
    creditNoteId: null,
    inboundDocumentId: null,
    flagId: flagKind ? id : null,
    flagKind,
    flagDetail: null,
    date: null,
  };
}

describe("groupKey", () => {
  it("names a known flag by its kind and any other flag as other_flag", () => {
    expect(groupKey(row("open_flag", "number_conflict"))).toBe(
      "number_conflict",
    );
    expect(groupKey(row("open_flag", "cancelled_in_source"))).toBe(
      "cancelled_in_source",
    );
    expect(groupKey(row("open_flag", "brand_new_kind"))).toBe("other_flag");
    expect(groupKey(row("open_flag", null))).toBe("other_flag");
  });

  it("puts a row kind it does not know under the general group", () => {
    const unknown = row("expense_missing_vat");
    (unknown as { kind: string }).kind = "kind_from_the_future";
    expect(groupKey(unknown)).toBe("other_flag");
  });
});

describe("groupExceptions", () => {
  it("keeps rows of an unknown kind instead of dropping them", () => {
    const unknown = row("open_flag", "brand_new_kind");
    const groups = groupExceptions(
      [
        row("expense_missing_vat"),
        unknown,
        row("open_flag", "number_conflict"),
      ],
      50,
    );
    const total = groups.reduce((sum, g) => sum + g.total, 0);
    expect(total).toBe(3);
    expect(groups.find((g) => g.key === "other_flag")?.rows).toEqual([unknown]);
  });

  it("orders groups in a fixed order and leaves empty ones out", () => {
    const groups = groupExceptions(
      [
        row("expense_missing_category"),
        row("open_flag", "amount_mismatch"),
        row("open_flag", "cancelled_in_source"),
      ],
      50,
    );
    expect(groups.map((g) => g.key)).toEqual([
      "amount_mismatch",
      "cancelled_in_source",
      "expense_missing_category",
    ]);
  });

  it("shows at most the limit per group and keeps the real total", () => {
    const many = Array.from({ length: 312 }, (_, i) =>
      row("expense_missing_receipt", null, `e${i}`),
    );
    const groups = groupExceptions(
      [...many, row("expense_missing_category")],
      50,
    );
    const group = groups.find((g) => g.key === "expense_missing_receipt")!;
    expect(group.total).toBe(312);
    expect(
      groups.find((g) => g.key === "expense_missing_category")?.total,
    ).toBe(1);
    expect(group.rows).toHaveLength(50);
    expect(group.rows[0]).toBe(many[0]);
  });

  it("caps at 50 by default", () => {
    expect(TODO_GROUP_LIMIT).toBe(50);
  });
});
