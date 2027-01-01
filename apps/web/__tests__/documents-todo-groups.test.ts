import { describe, it, expect } from "vitest";
import { groupKey, type ExceptionRow } from "@/lib/inbox";
import { groupRank } from "@/lib/inbox/group-exceptions";

const sortByGroup = <T extends Pick<ExceptionRow, "kind" | "flagKind">>(
  rows: T[],
) => [...rows].sort((a, b) => groupRank(a) - groupRank(b));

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
    inboxItemId: null,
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

describe("groupRank", () => {
  it("keeps rows of an unknown kind instead of dropping them", () => {
    const unknown = row("open_flag", "brand_new_kind");
    const sorted = sortByGroup([row("expense_missing_vat"), unknown]);
    expect(sorted).toHaveLength(2);
    expect(sorted[0]).toBe(unknown);
  });

  it("orders rows by their group", () => {
    const rows = sortByGroup([
      row("expense_missing_category"),
      row("open_flag", "amount_mismatch"),
      row("open_flag", "cancelled_in_source"),
    ]);
    expect(rows.map(groupKey)).toEqual([
      "amount_mismatch",
      "cancelled_in_source",
      "expense_missing_category",
    ]);
  });
});
